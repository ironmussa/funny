## Context

A message's images are JSON text in `messages.images`: a list of `{ type: 'image', source: { type: 'base64', media_type, data } }`. `enrichMessages` parses it for every reader: the browser's thread views, and the runner over the data channel (context recovery, forks, drafts).

## Decisions

### The reference is made in the HTTP response, not in the repository

The runner reads the same repository functions and hands the bytes to an agent or copies them to a fork. `toMessage` (`server/lib/message-response.ts`), which only answers clients, turns images into references. The data channel is untouched.

### Opt-in per request

An open tab from before a deploy, client-gpuix and the mocks do not know references. They send no `imageRefs` and get what they got. A new client against an older server has its unknown field dropped and gets base64, which it still shows.

### `idle` threads stay inline

`ThreadIdleStarter` puts the draft's images in the editor, and sends them back as base64. Fetching and encoding them again would add a failure mode to save one request on threads that hold one message. If a client still holds references when its thread goes back to `idle`, the starter leaves them out, and the runner uses the stored draft's images, as it does for any send without images.

### `private, no-cache` with an ETag, not `immutable`

The URL carries `v`, a hash of the content, so an edited draft gets a new URL. `immutable` would let the browser show an image without asking the server, also to another account signed in on that browser or to a sharee whose access was removed. With `no-cache` the browser keeps the bytes and asks on each use. The access check runs, and an unchanged image answers 304 with no body, before the message is read. Cost: one short request per image shown.

### Only known image types are served

`media_type` is stored as a client or an imported transcript wrote it. The route serves the four types an attachment may have; the mapping leaves anything else inline as it is. With `nosniff` (global) a stored value cannot become a page on funny's origin.

### Matching a local echo

`mergeMessagesById` recognizes the stored copy of a message shown optimistically by its text and its images. One side now has base64 and the other a reference, so it compares each image's type and base64 length, which the reference carries.

## Risks

- More requests when a thread with images opens. They are small, load lazily, and carry a body once per browser.
- A thumbnail appears a moment after its message. Its box has a minimum size and a fixed height, so the text does not move.
