## 1. Shared

- [x] 1.1 `MessageImageReference` in the message types; `imageRefs` in the thread contracts
- [x] 1.2 Repository read of one message's stored images, by thread and message

## 2. Server

- [x] 2.1 References in the message response, for a thread that is not `idle`
- [x] 2.2 `GET /api/threads/:id/messages/:messageId/images/:index`
- [x] 2.3 Tests: owner, sharee, stranger, other thread, 304, media type, opt-out, `idle`

## 3. Client

- [x] 3.1 Ask for references; show them in the card and the lightbox
- [x] 3.2 Match a local echo with its stored copy; leave references out of the idle starter
- [x] 3.3 Tests

## 4. Check

- [x] 4.1 Lint, typecheck, tests
- [x] 4.2 Open a thread with an image in an isolated instance
- [ ] 4.3 Compare `http.client.response_chars` for `threads.get` before and after a day of use
