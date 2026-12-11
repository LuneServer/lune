package stream

import (
	"errors"
	"testing"
)

func TestCompactFFmpegErr(t *testing.T) {
	cases := []struct {
		name string
		out  string
		want string
	}{
		{
			name: "only the generic no-output line",
			out:  "[out#0/null @ 0x55d972822700] Nothing was written into output file, because at least one of its streams received no packets.\n",
			want: "encoder produced no output; not supported by this hardware or driver",
		},
		{
			name: "prefers the specific cause before the no-output line",
			out:  "[vaapi @ 0x1234abcd] No usable encoding profile found.\n[out#0/null @ 0x55d972822700] Nothing was written into output file, because at least one of its streams received no packets.\n",
			want: "No usable encoding profile found.",
		},
		{
			name: "strips the pointer prefix",
			out:  "[h264 @ 0xdeadbeef] Failed to open codec\n",
			want: "Failed to open codec",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := compactFFmpegErr([]byte(tc.out), errors.New("exit status 1")); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
	if got := compactFFmpegErr(nil, errors.New("boom")); got != "boom" {
		t.Fatalf("empty output should fall back to the error, got %q", got)
	}
}
