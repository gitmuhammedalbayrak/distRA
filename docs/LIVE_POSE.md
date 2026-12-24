# Live state of a city (#47)

Whoever has the 3D view open sees everybody else walk, sit down, talk and type, in the whole city and not
only in the own room, at home and as a visitor of another city. The live state is kept in memory; nothing
of it is recorded.

- `distra/realtime.py`: the hub with the state of one process.
- `distra/realtime_bus.py`: connects the hubs of all processes that serve the same world.
- `distra/realtime_api.py`, `distra/realtime_stream.py`: requests and streams, the same for both servers.

The paths below are those of the federation server (`/api/v1/...`, visitor token). The desktop server has
the same ones under `/api/gui/...`; with `remote` it passes them on to the city that is being visited.

## The stream

`GET /api/v1/realtime/world` answers with server-sent events for the whole city. The first one is `hello`
with the full state, then every change follows. `hello` may come again, after a change of access rights or
when a connection was too slow; it always replaces everything.

| Event | Content |
|---|---|
| `hello` | `now`, `you`, `kind`, `land`, `layout_rev`, `presence` by room, `poses`, `seats`, `voice`, `typing`, `silenced` (the houses in which the viewer may not speak), the last 200 lines of `chat` |
| `pose` | `room_id`, `actor`, `kind`, `x`, `y`, `z`, `w`, `yaw`, `mode`, `seat`, `look`, `seq`, `ct`, `t` |
| `pose_gone` | `actor` closed the 3D view, left the city or entered a room that is closed to the viewer |
| `presence` | `room_id` and everybody in it (`people`); AI staff at work on their task have `working: true`, people who have long been without a position `placeless: true` |
| `seat` | `seat`, `room_id` and who sits there (`actor`, null when it is free) |
| `act` | A gesture: `wave`, `clap`, `cheer`, `laugh`, `shrug`, `nod`, `shake`, `point`, `dance`, `drink`, `greet`, `think`. `read` comes again every 12 seconds while somebody reads a book, and holds for 20 |
| `typing` | `room_id`, `actor`, `on` |
| `chat` | `id`, `room_id`, `actor`, `kind`, `text`, `mode`, `to`, `client_id`, `ttl_ms`, `ts`, `x`, `z` |
| `voice_state`, `webrtc_signal`, `moderation` | As on the stream of one room; a signal goes only to its target |
| `layout` | `room_id`, `rev`: furniture, a document on a desk or a building changed, load the world map again. `room_id` null: more than one room |
| `document` | `room_id`, `id`: somebody has written in this document, read it again if it is open |
| `ping` | `now`; every 3 seconds. A client may count 12 seconds of silence as a broken connection. It has to answer with a position if it has not sent one for a while, see "Leaving" |
| `bye` | The end; `reason` is `expired`, `kicked` or `closed`. Do not dial again |

Times (`now`, `t`, `ts`) are milliseconds since 1970 on the server; only the per-room stream of version 1.0
keeps its older units. A connection that ends without `bye` may be dialled again at once.

`GET /api/v1/world-map` and `GET /api/gui/state` contain a `layout_rev` as well. If the one in `hello` is
different, something changed after the map was loaded. A `layout` event whose `rev` is not greater tells
nothing new: the map already contains that change.

An `EventSource` cannot read the body of an error. Therefore the desktop server answers a visitor's stream
that has no future with status 200 and a single `bye`: `host_too_old`, `expired`, `kicked` or `closed`. If
the host does not answer at the moment, the status is 502 and the browser dials again.

## Requests

| Request | Body | Answer |
|---|---|---|
| `POST /pose` | `room_id`, `x`, `y`, `z`, `w`, `yaw`, `mode`, `seat`, `look`, `seq`, `ct`, `enter` | `{"accepted": true}`, or false with `reason` `rate`, `old` or `gone` (the room has just been removed) |
| `POST /pose` | `gone: true`, `seq`, `ct` | The person closed the 3D view. It does not count if a newer page of theirs has already sent a position |
| `POST /seat` | `room_id`, `seat` (null: stand up) | 409 with `by` if somebody else sits there, 404 if the seat is not in this room |
| `POST /act` | `room_id`, `act` | 4 in 5 seconds, then `{"accepted": false}` |
| `POST /typing` | `room_id`, `on` | Ends by itself after 6 seconds |
| `POST /chat/send` | `room_id`, `text`, `mode`, `to`, `client_id` | `{"message": ...}`; 429 after 5 lines in 5 seconds |
| `POST /agent-chat` | `agent`, `question`, `room_id` | `{"reply": ...}`; with `room_id` question and answer are part of the talk in the room |

**Coordinates.** In a room, metres from its centre and floor. Outdoors `room_id` is null and the numbers are
metres of the world. `w` (may be missing) is the width of the room on the sender's map. When somebody has built,
two people see different walls for a moment. If `w` is not the width on the own map, count from the wall at the
smaller `x`: it is usually the other one that has moved. `mode` is `stand`, `walk`, `run`, `jump`, `sit` or `fish`.

**Entering.** A position counts only for the place where one is (403 otherwise). `enter: true` moves the
person there first, if the room is open to them. So the first position in a new room is also the step
through the door.

**Order.** `seq` starts at the time in milliseconds at which the page was loaded and grows by one per
position; `ct` is the sender's clock in milliseconds and helps others to play the movement back smoothly.
A position that a newer one has overtaken is dropped (`old`); `newest` is the `seq` of the one that counts. If
the page has never sent that number, the person plays in a newer window. On another computer the one that
entered last counts.

**Rate.** About 12 positions a second. Faster ones are dropped, not queued, and so is what a slow listener
could not take in time: of every person only the newest position waits. The request log mentions
accepted positions and typing only with `--log-level debug`.

**Leaving.** A position disappears 10 seconds after the last sign of life. Presence ends 6 seconds after the
stream has closed, unless it opens again. After `gone`, steps that were still on the way do not count any more.

An open stream is a sign of life as well, but only for 30 seconds after the last position. A computer that falls
asleep or loses its network does not close anything, and a proxy on the way (every city with an `https` address has
one) keeps its stream open for many minutes. Without a proxy the stream counts as dead when nothing has come back
for 8 seconds. In both cases the person is gone at once, with seat and microphone, and enters again with the next
position. A browser hardly runs a timer in a hidden tab, but it does pass on the events of a stream. So the page
answers a `ping` with its position if it has not sent one for 10 seconds.

Who travels to another city leaves as soon as the host has let them in. With `boarding: true` in
`/api/gui/travel/embark` they still walk to the bus in sight of the others and send `gone` when they get on.

**Without a position.** The city often knows the room of a person, but not the place: they are on the way here,
their 3D view is still loading or has just been closed, or they use a program or the 2D page of version 1.3. Do
not invent a place. Leave them where they were seen last until their presence ends, or do not show them yet; a
list of people should name them already, because they hear what is said in the room. After a minute without a
position and without an open stream the city marks them with `placeless`: nobody will get to know where they are,
so they may be shown anywhere in the room. AI staff never have a position.

**Seats** belong to whoever takes them first. A seat is free again when the person stands up, enters another
room or leaves. Its name is the `id` of the furniture on the world map, a colon and a number. Nobody can take a
seat whose furniture stands in another room; with a position such a `seat` is left out.

## Who sees and hears what

- With strict access control everybody gets only the rooms they may read. Who walks into a closed room
  disappears like somebody who left.
- `say` reaches the room, outdoors everybody within 25 metres; `shout` the building, outdoors everybody
  outdoors; `whisper` only the person `to`, who may be in any room that is open to the speaker.
- Whoever has no position at the moment, because their page is loading or their line is gone, hears what is said where
  they were last. The lines of `hello` are those that have reached the viewer before and those of the place where they
  are. Before their first position guests get only whispers, people of the city everything that they may read.
- Visitors speak and act only in the name of their token. A guest who is muted cannot talk, type or make
  gestures, and cannot whisper from elsewhere to somebody in the building. A guest who is thrown out loses the
  stream (`kicked`) and cannot open it again with the same token.
- Agents answer visitors only in rooms open to them. All visitors together may ask 10 questions in 10 minutes.
- What an agent says aloud in a room comes only from documents that everybody may read who may enter that room,
  whoever is there at the moment, because the talk is kept for those who come later. In a room that strangers may
  enter these are the documents open to strangers. In private an agent uses all that the person who asks may read.
  An agent talks about its standing task only among people of the city. What the staff writes comes only from
  documents that everybody may read who may read what lies on its desk.

## Visiting another city

The browser of a visitor talks only to the `distra gui` of its own computer, which passes everything with
`remote` on to the `distra serve` of the host (`distra/travel.py`, `distra/visit_link.py`).

- Three connections to the host stay open between the requests. So a step needs half a round trip and not
  two or three. The stream of the city has a connection of its own.
- A position that has not arrived after 2 seconds is given up, together with its connection.
- Where only a proxy may go out to the internet, the connections go through it: `HTTPS_PROXY`, `HTTP_PROXY` and
  `NO_PROXY`, or the settings of Windows and macOS.
- The token is renewed 15 minutes before it ends. If it has ended all the same, for example because the
  computer was asleep, the visit begins anew under the same name; the page just goes on.
- While the host cannot be reached, the page keeps the city as it was the last time, its requests get a 502
  and it dials the stream again and again. It is up to the visitor to wait or to travel home.
- A page that is opened meanwhile may have nothing to show of that city, for example after a restart of `distra gui`. It
  shows home then and says why: `GET /api/gui/state` answers with the city at home, and `remote_visit` has `active: false`.
  The visitor can try again or end the visit. Until then the page asks for `/api/gui/state?home=1` and stays at home, also
  when the host answers again: nobody is taken to another city in the middle of their work.
- If the host does not answer when somebody arrives, the visit ends, and they stand at the stop at home as before.
- An answer of the host has to be complete in time, not only to begin. A long one, like the world map or a
  document, may take up to a minute longer as long as 4 KB arrive per second. The board of departures waits 5
  seconds for all cities together.
- An answer that no city would give counts as a host that cannot be reached. Whatever a host does or sends, it cannot
  keep its visitors: who travels home is at home at once, also if the goodbye to the host gets lost.
- `GET /api/gui/state` tells both names: `local_actor` at home and `viewer_actor` in the city on the screen.
  They are different when somebody there already has the name of the visitor (see "Names" in `API.md`).

## Several programs for one world

`distra gui` and `distra serve` are usually separate processes: the visitor's position arrives in one and the
browser that has to show it is connected to the other. The processes find each other through two files in
the world directory. One holds a lock (`.realtime.lock`) and listens on a loopback port that it writes to
`.realtime.json`, together with a key; the others connect and prove that they can read the key. When the
leader ends, however it ends, another process takes over within a second and all tell each other their
state again. Nothing has to be configured.

Other programs (`distra` on the command line, MCP agents) change the same database. While somebody watches,
the servers look once a second who is where and whether desks or documents were created or deleted.
Changed names, moved furniture and new text of an existing document from other programs show up when the
page loads the state the next time.

The world directory has to be on a local disk: file locks of network drives are not reliable enough. All
servers of a world have to run on the same computer.

## Clients of version 1.0

`GET /api/v1/realtime/events?room_id=` still streams one room: a `snapshot`, then `pose`, `chat`,
`voice_state`, `webrtc_signal` and `moderation` of that room. `POST /pose` without `seq` and `ct` and
`POST /chat/send` without `mode` work as before.

## Measured

`python scripts/benchmark_live_pose.py` starts the servers as separate processes, simulates the browsers and
puts a line with a delay between the two cities. Linux, 4 shared cores under load from other work, Python 3.13:

| Way of a position from one browser to the other | p50 | p95 |
|---|---:|---:|
| Two people at home, one process | 1.1 ms | 3.9 ms |
| Visitor to host, three processes, same computer | 2.7 ms | 7.7 ms |
| Host to visitor | 1.7 ms | 7.4 ms |
| Visitor to host, 50 ms there and back | 28 ms | 32 ms |
| Host to visitor | 27 ms | 31 ms |
| Visitor to host, 100 ms there and back | 53 ms | 58 ms |
| Host to visitor | 53 ms | 58 ms |

The page plays the movement of others back a moment later, so that uneven delays do not show. While a visitor
walks from the door to a desk, the host sees them 0.13 s behind on the same computer, and 0.18 s behind with
100 ms there and back. Between street, entrance and hall it is no different. With 400 ms there and back, half
of it uneven, it is 0.7 s, still without a jump.

When the line stands still for 3 seconds, is cut or is away for 5 seconds, or when one of the servers is killed
and starts again while both walk, each sees the other in the right place again mostly within 1.5 s and at the
latest 2.5 s after it works. Whoever sits at a desk meanwhile stays there for the others.

From the departure until the visited city is there with everybody in it: 0.04 s, 0.24 s and 0.43 s.

Everybody walks through one room and sends 10 positions a second:

| People | Server CPU (one core) | Positions received by each | Download of each |
|---:|---:|---:|---:|
| 2 | 2 % | 20/s | 5 KiB/s |
| 5 | 5 % | 50/s | 13 KiB/s |
| 10 | 8 % | 100/s | 25 KiB/s |
| 20 | 16 % | 200/s | 51 KiB/s |

Somebody who stands still sends one position every 2 seconds.
