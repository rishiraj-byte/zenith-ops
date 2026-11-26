"""Synthetic night-sky video with one meteor streak per 2-s loop (for Chromium --use-file-for-fake-video-capture)."""
import random, sys
W, H, FPS, N = 640, 360, 30, 60
out = sys.argv[1] if len(sys.argv) > 1 else '/tmp/streak.y4m'
random.seed(7)
stars = [(random.randrange(W), random.randrange(H)) for _ in range(60)]
with open(out, 'wb') as f:
    f.write(f'YUV4MPEG2 W{W} H{H} F{FPS}:1 Ip A1:1 C420jpeg\n'.encode())
    for k in range(N):
        y = bytearray([18]) * (W * H)
        for (sx, sy) in stars: y[sy * W + sx] = 120
        if 30 <= k < 40:                       # meteor: 40-px segment advancing 25 px/frame along a diagonal
            s = (k - 30) * 25
            for t in range(s, s + 40):
                x, yy = 120 + t, 60 + int(t * 0.45)
                if 0 <= x < W - 1 and 0 <= yy < H - 1:
                    for dx in (0, 1):
                        for dy in (0, 1): y[(yy + dy) * W + x + dx] = 235
        f.write(b'FRAME\n'); f.write(bytes(y)); f.write(bytes([128]) * (W * H // 2))
print(out)
