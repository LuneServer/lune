package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/gate"
)

// GateController is Lune's control interface to the separate-process lune-gate binary.
type GateController interface {
	Status(ctx context.Context) (gate.Status, error)
	ListDevices(ctx context.Context, userID string) ([]gate.Device, error)
	ApproveDevice(ctx context.Context, id string) error
	AssignDevice(ctx context.Context, id, userID, username string) error
	RevokeDevice(ctx context.Context, id, reason string) error
	RevokeUserDevices(ctx context.Context, userID, reason string) (int, error)
	OpenPair(ctx context.Context, req gate.OpenPairRequest) (gate.OpenPairResponse, error)
	UpdateConfig(ctx context.Context, cfg gate.RuntimeConfig) error
}

// NewUnixGateClient connects to lune-gate's Unix-socket-only control API.
func NewUnixGateClient(sockPath string, secret []byte) GateController {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", sockPath)
		},
	}
	return &unixGateClient{
		secret: append([]byte(nil), secret...),
		client: &http.Client{Transport: tr, Timeout: 5 * time.Second},
	}
}

type unixGateClient struct {
	secret []byte
	client *http.Client
}

func (c *unixGateClient) do(ctx context.Context, method, pathWithQuery string, body any, out any) error {
	var raw []byte
	var err error
	if body != nil {
		raw, err = json.Marshal(body)
		if err != nil {
			return err
		}
	}
	pathOnly, _, _ := strings.Cut(pathWithQuery, "?")
	req, err := http.NewRequestWithContext(ctx, method, "http://lune-gate.internal"+pathWithQuery, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set(gate.HeaderGateCtrl, gate.SignControl(c.secret, method, pathOnly, time.Now().UTC().Unix(), raw))

	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	respRaw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 400 {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(respRaw, &errBody)
		msg := strings.TrimSpace(errBody.Error)
		if msg == "" {
			msg = resp.Status
		}
		if resp.StatusCode == http.StatusNotFound {
			return gate.ErrDeviceNotFound
		}
		if resp.StatusCode == http.StatusForbidden && strings.Contains(strings.ToLower(msg), "maximum") {
			return gate.ErrDeviceLimitReached
		}
		return errors.New(msg)
	}
	if out != nil && len(respRaw) > 0 {
		return json.Unmarshal(respRaw, out)
	}
	return nil
}

func (c *unixGateClient) Status(ctx context.Context) (gate.Status, error) {
	var st gate.Status
	err := c.do(ctx, http.MethodGet, "/_gate_ctrl/status", nil, &st)
	return st, err
}

func (c *unixGateClient) ListDevices(ctx context.Context, userID string) ([]gate.Device, error) {
	p := "/_gate_ctrl/devices"
	if userID != "" {
		p += "?user_id=" + url.QueryEscape(userID)
	}
	var resp struct {
		Devices []gate.Device `json:"devices"`
	}
	if err := c.do(ctx, http.MethodGet, p, nil, &resp); err != nil {
		return nil, err
	}
	return resp.Devices, nil
}

func (c *unixGateClient) ApproveDevice(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodPost, fmt.Sprintf("/_gate_ctrl/devices/%s/approve", url.PathEscape(id)), nil, nil)
}

func (c *unixGateClient) AssignDevice(ctx context.Context, id, userID, username string) error {
	return c.do(ctx, http.MethodPost, fmt.Sprintf("/_gate_ctrl/devices/%s/assign", url.PathEscape(id)), map[string]string{
		"user_id":  userID,
		"username": username,
	}, nil)
}

func (c *unixGateClient) RevokeDevice(ctx context.Context, id, reason string) error {
	p := fmt.Sprintf("/_gate_ctrl/devices/%s", url.PathEscape(id))
	if reason != "" {
		p += "?reason=" + url.QueryEscape(reason)
	}
	return c.do(ctx, http.MethodDelete, p, nil, nil)
}

func (c *unixGateClient) RevokeUserDevices(ctx context.Context, userID, reason string) (int, error) {
	p := fmt.Sprintf("/_gate_ctrl/users/%s/devices", url.PathEscape(userID))
	if reason != "" {
		p += "?reason=" + url.QueryEscape(reason)
	}
	var resp struct {
		Revoked int `json:"revoked"`
	}
	err := c.do(ctx, http.MethodDelete, p, nil, &resp)
	return resp.Revoked, err
}

func (c *unixGateClient) OpenPair(ctx context.Context, req gate.OpenPairRequest) (gate.OpenPairResponse, error) {
	var res gate.OpenPairResponse
	err := c.do(ctx, http.MethodPost, "/_gate_ctrl/pair", req, &res)
	return res, err
}

func (c *unixGateClient) UpdateConfig(ctx context.Context, cfg gate.RuntimeConfig) error {
	return c.do(ctx, http.MethodPut, "/_gate_ctrl/config", cfg, nil)
}

func revokeGateUserWithRetry(ctx context.Context, ctrl GateController, userID, reason string, logger *slog.Logger) error {
	if ctrl == nil {
		return nil
	}
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if _, err := ctrl.RevokeUserDevices(ctx, userID, reason); err == nil {
			return nil
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	if logger != nil {
		logger.Error("failed to revoke user's Airlock devices", "user_id", userID, "reason", reason, "error", lastErr)
	}
	return lastErr
}

func assignGateDeviceWithRetry(ctx context.Context, ctrl GateController, devID, userID, username string, logger *slog.Logger) {
	if ctrl == nil || devID == "" {
		return
	}
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctrl.AssignDevice(ctx, devID, userID, username); err == nil {
			return
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(150 * time.Millisecond):
		}
	}
	if logger != nil {
		logger.Error("failed to assign invite-admitted Airlock device to user", "device_id", devID, "user_id", userID, "username", username, "error", lastErr)
	}
}
