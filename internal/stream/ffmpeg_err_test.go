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
			want: "encoder failed to start; not supported by this hardware or driver",
		},
		{
			name: "prefers the specific cause before the no-output line",
			out:  "[vaapi @ 0x1234abcd] No usable encoding profile found.\n[out#0/null @ 0x55d972822700] Nothing was written into output file, because at least one of its streams received no packets.\n",
			want: "No usable encoding profile found.",
		},
		{
			name: "skips ffmpeg 7 teardown lines after the cause",
			out: "[av1_vaapi @ 0x5f1c] No usable encoding entrypoint found for profile VAProfileAV1Profile0 (32).\n" +
				"[vost#0:0/av1_vaapi @ 0x5f2d] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.\n" +
				"[vf#0:0 @ 0x5f3e] Error sending frames to consumers: Function not implemented\n" +
				"[vf#0:0 @ 0x5f3e] Task finished with error code: -38 (Function not implemented)\n" +
				"[vf#0:0 @ 0x5f3e] Terminating thread with return code -38 (Function not implemented)\n" +
				"[vost#0:0/av1_vaapi @ 0x5f2d] Could not open encoder before EOF\n" +
				"[vost#0:0/av1_vaapi @ 0x5f2d] Task finished with error code: -22 (Invalid argument)\n" +
				"[vost#0:0/av1_vaapi @ 0x5f2d] Terminating thread with return code -22 (Invalid argument)\n" +
				"[out#0/null @ 0x5f4f] Nothing was written into output file, because at least one of its streams received no packets.\n",
			want: "No usable encoding entrypoint found for profile VAProfileAV1Profile0 (32).",
		},
		{
			name: "only teardown lines",
			out:  "[vost#0:0/av1_vaapi @ 0x5f2d] Terminating thread with return code -22 (Invalid argument)\n[out#0/null @ 0x5f4f] Nothing was written into output file, because at least one of its streams received no packets.\n",
			want: "encoder failed to start; not supported by this hardware or driver",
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
