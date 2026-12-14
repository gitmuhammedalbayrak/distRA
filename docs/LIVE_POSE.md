# Live positions inside a room (#47)

People in the same room see each other move. Each browser sends its own position about 8 times a
second while it stands in a room (only when it moved more than 2 cm or turned, plus a keep-alive every
2 s). The room's event stream (`/api/gui/realtime/events`, SSE) carries everyone else's position as
`pose` events; the 3D scene eases each avatar toward its latest pose (exponential smoothing, time
constant 0.1 s) and plays the walk animation while it moves.

- **Room-local coordinates.** A pose is metres from the room's centre plus the heading. Host and
  visitor build their scenes separately and may place the same room at different world positions; the
  room-local pose lands correctly on both.
- **Who may publish.** Only someone with a live session in that room. The server drops updates that
  come faster than every 80 ms (12.5 Hz) instead of queueing them. Poses are kept in memory only and
  leave the snapshot after 10 s.
- **Visitors.** A visitor's GUI forwards its pose to the host (`POST /api/v1/pose`, visitor token);
  the host's room stream carries it to everyone there, the visitor included.
- **Same hub for both servers.** The host's GUI and federation server must share one realtime hub, as
  the cluster deployment does (`cluster_bootstrap.py`). When `distra gui` and `distra serve` run as two
  separate processes, visitors' poses and chat reach the federation server's hub but not the GUI's;
  this limitation already applied to chat.

## Measured cost

`python scripts/benchmark_live_pose.py` on a laptop (Intel Core Ultra, Windows 11, Python 3.13),
everyone in one room at 8 Hz, every person also listening:

| People in the room | Poses/s (server) | Server CPU per pose | Server CPU per second | Events/s per listener | Download per listener |
|---:|---:|---:|---:|---:|---:|
| 2 | 16 | 10.5 µs | 0.2 ms | 16 | 2.3 KiB/s |
| 5 | 40 | 16.2 µs | 0.6 ms | 40 | 5.8 KiB/s |
| 10 | 80 | 24.5 µs | 2.0 ms | 80 | 11.6 KiB/s |

One update is an 82-byte JSON POST; on localhost the round trip took 5.3 ms on average (p95 18 ms).
Upload per person is therefore about 8 × (82 B + HTTP headers) ≈ 2–3 KiB/s while moving and almost
nothing while standing still. Download grows with the number of people in the room (about 1.2 KiB/s
per other person who is moving). CPU per pose grows slowly with the number of listeners because each
event is copied into every listener's queue.

The browser side was checked with the end-to-end test
`test_host_sees_the_visitor_walk_inside_the_room`: the host's scene follows a visitor's two moves
within 0.15 m. Rendering cost in the browser was not measured separately.
