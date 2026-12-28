# Tasks

## 1. The tour

- [ ] 1.1 `e2e/tour/screens.ts` with every view, tool and settings page, and the test that compares it with the client's registries. Verify by removing an entry: the test fails.
- [ ] 1.2 Seed the made-up data through the fixtures of `e2e/`.
- [ ] 1.3 `e2e/tour/tour.spec.ts`: visit each screen by theme, language and size, and write the record. Verify twice on one commit with equal ids.
- [ ] 1.4 The recorders of D3, each with a page that has the problem and one that does not. One error with two times (`2026-12-28T10:30:00Z`, another hour) is one id, and a request that fails with no answer is recorded.

## 2. The night

- [ ] 2.1 One more part in `e2e-nightly.yml`, which uploads the record and the screenshots. The tour is a Playwright project of its own, which the other parts leave out: verify with `--list` that each test is in one of them only.
- [ ] 2.2 Read the time of three nights: the part ends within 20 minutes.

## 3. The automation

- [ ] 3.1 `scripts/app-tour.ts` and `.funny/automations/app-tour.yaml`, with tests, as `failing-e2e`.
- [ ] 3.2 Read the first findings with a person, and take out the kinds that only make noise.

## 4. Decide

- [ ] 4.1 After four weeks, decide with a person whether an agent that explores (design D5) is worth its own change.
