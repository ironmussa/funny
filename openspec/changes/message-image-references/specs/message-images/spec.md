## ADDED Requirements

### Requirement: Thread reads send image references on request

`threads.get` and `threads.messages` SHALL send each image of a message as a reference (media type, base64 length and URL) when the request sets `imageRefs`, and as base64 otherwise.

#### Scenario: A client that asks for references

- **WHEN** a client reads a thread that is not `idle` with `imageRefs`
- **THEN** no message, including the leading and last user messages, carries base64
- **AND** each image names the URL that serves it

#### Scenario: A client that does not know references

- **WHEN** a client reads a thread without `imageRefs`
- **THEN** its images are the stored base64, as before

#### Scenario: A draft's images

- **WHEN** a client reads an `idle` thread with `imageRefs`
- **THEN** its images are the stored base64, so the prompt can load and send them

#### Scenario: The runner reads messages

- **WHEN** a runner reads a thread's messages over the data channel
- **THEN** the images are the stored base64

### Requirement: An image is served under its thread's access

The server SHALL serve an image only to a user who may view its thread, and SHALL answer 404 to anyone else, whether or not the image exists. The check SHALL run on every request, including one that revalidates a kept copy.

#### Scenario: Owner and sharee

- **WHEN** the owner or a user the thread is shared with asks for the image
- **THEN** the server answers its bytes with its media type

#### Scenario: Stranger

- **WHEN** a user without access asks for the image, with or without an `If-None-Match`
- **THEN** the server answers 404

#### Scenario: A message of another thread

- **WHEN** the message in the URL belongs to a thread other than the one in the URL
- **THEN** the server answers 404

#### Scenario: Unchanged image

- **WHEN** a user with access asks again with the ETag of the kept copy
- **THEN** the server answers 304 without a body

#### Scenario: Unknown media type

- **WHEN** a stored image's media type is not one an attachment may have
- **THEN** the route answers 404 and the thread read leaves the image inline
