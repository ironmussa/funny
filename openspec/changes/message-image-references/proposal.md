## Why

`threads.get` moved 558 MB in one day, 74% of everything the client downloaded. In the threads opened most, pasted images were about 36% of the payload (estimated from the stored rows): one thread sent 2.3 MB of base64 on every open. The same bytes are parsed as JSON, kept in the thread's payload and in the kept snapshots, and sent again on each reopen, resync and grid load.

## What Changes

- `threads.get` and `threads.messages` accept `imageRefs`. With it, an image of a message comes as a reference (its type, its size and a URL) instead of its base64.
- The server serves an image at `GET /api/threads/:id/messages/:messageId/images/:index`, with the thread's own view access. The browser keeps it and asks whether it is still good on each use, so a user who lost access gets nothing from the cache.
- The web client asks for references and shows them in the message card and the lightbox.
- A thread that is `idle` keeps its images inline: its starter loads the draft's images into the prompt and sends them back.

Not changed: how images are stored, what the runner reads over the data channel (agents need the bytes), what a client sends, and the answer to a client that does not ask for references.

## Capabilities

### New Capabilities

- `message-images`: how a stored message's images reach a client.

## Impact

- `packages/shared`: `Message.images` may hold references; the thread contracts take `imageRefs`; a repository read of one message's images.
- `packages/server`: response mapping, one REST route.
- `packages/client`: thread API, image URLs, the local echo's match with its stored copy.
- No migration.
