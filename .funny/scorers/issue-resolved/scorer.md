---
name: issue-resolved
target: run
labels:
  - value: solved
    score: 3
  - value: partly
    score: 2
  - value: cannot-tell
    score: 1
  - value: not-solved
    score: 0
passing_score: 3
sampling_rate: 100
---

Did the merged change solve the problem the issue reports?

Work in this order:

1. Read the issue. Write down for yourself the problem it reports, as something a person could observe, and every case it names.
2. Read the diff and the code around it. Find the cause of the problem in the code, and check whether the change acts on that cause.
3. Decide on a label. Only then read the review verdicts: they are another opinion, not evidence. Green checks and a passed review do not show that the problem is solved.

Labels:

- **solved (3):** the change removes the cause, in every case the issue names.
- **partly (2):** the cause is removed for some of the cases, or the change is right and leaves out part of what the issue asks.
- **cannot-tell (1):** the code does not show it either way, for example when only production data would.
- **not-solved (0):** the change acts on something else, or hides the symptom and leaves the cause.

Do not lower the label for style, missing polish or work the issue did not ask for.

When the label is not `solved`, start the rationale with the step where it first went wrong and a colon:

- `triage`: the diagnosis or the acceptance criteria were wrong.
- `spec`: the approved spec decided something that does not solve the issue.
- `implement`: the criteria were right and the change does not meet them.
- `proof`: the regression test does not reproduce the reported problem.
- `review`: the defect was visible in the diff and the review let it through.

Name `triage` or `spec` only when the issue, the diff or a verdict shows it: you are not given their output. Otherwise name the first step you can see.

Then say in two or three sentences what you saw, naming files.
