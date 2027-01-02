## 1. Shared and protocol

- [x] 1.1 `AUTO_MODEL`, its context window and effort levels; refused by the registry rules
- [x] 1.2 `data:route_model` in the catalog, the proto and both generated clients

## 2. Server

- [x] 2.1 Worker: Switchyard, classifier window and calibration
- [x] 2.2 Engine process: lazy start, limits, idle stop, recovery after a crash
- [x] 2.3 Policy and thread history
- [x] 2.4 Data handler, model on the message, `thread:updated`
- [x] 2.5 `settings.getModelRouter`; the worker in the server's build

## 3. Runner

- [x] 3.1 Resolve `auto` before the launch, with a time limit and the default model as fallback
- [x] 3.2 Keep the turn's model on a steer, an approved call and a replay

## 4. Client

- [x] 4.1 The option in the picker when the server has the router (en, es, pt)
- [x] 4.2 The chosen model on the message, live

## 5. Install and docs

- [x] 5.1 `export-classifier.py`, `install.ts`, `docs/guides/auto-model.md`

## 6. Verification

- [x] 6.1 Isolated instance: the three levels, up and not down, failures move up, a killed engine, no engine installed
- [ ] 6.2 A complete turn answered by Claude on each level (the instance's Claude login had expired)
- [ ] 6.3 A sandbox thread set to Auto

## 7. Before it stops being experimental

- [ ] 7.1 Tune the thresholds with real threads
- [ ] 7.2 Review the licenses of Switchyard's dependencies and decide how to distribute the files
