## ADDED Requirements

### Requirement: A parent's message to a child on a runner it does not reach is held

A message from a thread to one it started with `funny_spawn_thread` SHALL be held when the sender's
runner may not serve the child's project, unless the child takes messages directly. The child's
messages to its parent SHALL NOT be held.

#### Scenario: Parent to child on another runner

- **WHEN** the owner approved child B on another runner and its parent A sends it a message
- **THEN** the message is held in B until the owner sends it

#### Scenario: Child to parent

- **WHEN** B sends a message to A
- **THEN** it is delivered without being held
