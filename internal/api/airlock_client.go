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

	"github.com/LuneServer/lune/internal/airlock"
)

// AirlockController is Lune's control interface to the separate-process lune-airlock binary.
type AirlockController interface {
	Status(ctx context.Context) (airlock.Status, error)
	ListDevices(ctx context.Context, userID string) ([]airlock.Device, error)
	ApproveDevice(ctx context.Context, id string) error
	AssignDevice(ctx context.Context, id, userID, username string) error
	RevokeDevice(ctx context.Context, id, reason string) error
	RevokeUserDevices(ctx context.Context, userID, reason string) (int, error)
	OpenPair(ctx context.Context, req airlock.OpenPairRequest) (airlock.OpenPairResponse, error)
	UpdateConfig(ctx context.Context, cfg airlock.RuntimeConfig) error
}

// NewUnixAirlockClient connects to lune-airlock's Unix-socket-only control API.
func NewUnixAirlockClient(sockPath string, secret []byte) AirlockController {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", sockPath)
		},
	}
	return &unixAirlockClient{
		secret: append([]byte(nil), secret...),
		client: &http.Client{Transport: tr, Timeout: 5 * time.Second},
	}
}

type unixAirlockClient struct {
	secret []byte
	client *http.Client
}

func (c *unixAirlockClient) do(ctx context.Context, method, pathWithQuery string, body any, out any) error {
	var raw []byte
	var err error
	if body != nil {
		raw, err = json.Marshal(body)
		if err != nil {
			return err
		}
	}
	pathOnly, _, _ := strings.Cut(pathWithQuery, "?")
	req, err := http.NewRequestWithContext(ctx, method, "http://lune-airlock.internal"+pathWithQuery, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set(airlock.HeaderAirlockCtrl, airlock.SignControl(c.secret, method, pathOnly, time.Now().UTC().Unix(), raw))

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
			return airlock.ErrDeviceNotFound
		}
		if resp.StatusCode == http.StatusForbidden && strings.Contains(strings.ToLower(msg), "maximum") {
			return airlock.ErrDeviceLimitReached
		}
		return errors.New(msg)
	}
	if out != nil && len(respRaw) > 0 {
		return json.Unmarshal(respRaw, out)
	}
	return nil
}

func (c *unixAirlockClient) Status(ctx context.Context) (airlock.Status, error) {
	var st airlock.Status
	err := c.do(ctx, http.MethodGet, "/_airlock_ctrl/status", nil, &st)
	return st, err
}

func (c *unixAirlockClient) ListDevices(ctx context.Context, userID string) ([]airlock.Device, error) {
	p := "/_airlock_ctrl/devices"
	if userID != "" {
		p += "?user_id=" + url.QueryEscape(userID)
	}
	var resp struct {
		Devices []airlock.Device `json:"devices"`
	}
	if err := c.do(ctx, http.MethodGet, p, nil, &resp); err != nil {
		return nil, err
	}
	return resp.Devices, nil
}

func (c *unixAirlockClient) ApproveDevice(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodPost, fmt.Sprintf("/_airlock_ctrl/devices/%s/approve", url.PathEscape(id)), nil, nil)
}

func (c *unixAirlockClient) AssignDevice(ctx context.Context, id, userID, username string) error {
	return c.do(ctx, http.MethodPost, fmt.Sprintf("/_airlock_ctrl/devices/%s/assign", url.PathEscape(id)), map[string]string{
		"user_id":  userID,
		"username": username,
	}, nil)
}

func (c *unixAirlockClient) RevokeDevice(ctx context.Context, id, reason string) error {
	p := fmt.Sprintf("/_airlock_ctrl/devices/%s", url.PathEscape(id))
	if reason != "" {
		p += "?reason=" + url.QueryEscape(reason)
	}
	return c.do(ctx, http.MethodDelete, p, nil, nil)
}

func (c *unixAirlockClient) RevokeUserDevices(ctx context.Context, userID, reason string) (int, error) {
	p := fmt.Sprintf("/_airlock_ctrl/users/%s/devices", url.PathEscape(userID))
	if reason != "" {
		p += "?reason=" + url.QueryEscape(reason)
	}
	var resp struct {
		Revoked int `json:"revoked"`
	}
	err := c.do(ctx, http.MethodDelete, p, nil, &resp)
	return resp.Revoked, err
}

func (c *unixAirlockClient) OpenPair(ctx context.Context, req airlock.OpenPairRequest) (airlock.OpenPairResponse, error) {
	var res airlock.OpenPairResponse
	err := c.do(ctx, http.MethodPost, "/_airlock_ctrl/pair", req, &res)
	return res, err
}

func (c *unixAirlockClient) UpdateConfig(ctx context.Context, cfg airlock.RuntimeConfig) error {
	return c.do(ctx, http.MethodPut, "/_airlock_ctrl/config", cfg, nil)
}

func revokeAirlockUserWithRetry(ctx context.Context, ctrl AirlockController, userID, reason string, logger *slog.Logger) error {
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

func assignAirlockDeviceWithRetry(ctx context.Context, ctrl AirlockController, devID, userID, username string, logger *slog.Logger) {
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
