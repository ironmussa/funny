# Baseline

Measured on 2026-12-22, before the change was deployed, over the last 30 days, on the SQLite database of the local server. Gate figures come from `scripts/factory-gate-audit.ts`; first reviews and run cost from the runs' stored verdicts and `cost_usd`, with the rule of `reviewAllowsMerge` (a code smell never blocks).

| Figure                                        | Factory A (`n2a7CD3J…`)     | Factory B (`MQh63r9U…`)     |
| --------------------------------------------- | --------------------------- | --------------------------- |
| Runs started                                  | 56 (2026-12-15 to 12-16)    | 106 (2026-11-23 to 12-14)   |
| Merged                                        | 26                          | 60                          |
| Regression proof held                         | 16 of 80 decisions          | 0 of 18 decisions           |
| Review held                                   | 13 of 58 decisions          | 2 of 5 decisions            |
| First review passed                           | 36 of 44 runs with a review | 62 of 65 runs with a review |
| Blocking verdicts (carried ones left out)     | 13 of 58                    | 8 of 126                    |
| Review cost, from the gate records            | $107.52 (58 decisions)      | $13.15 (5 decisions)        |
| Median cost of a run                          | $7.06 (29 runs with a cost) | $4.41 (96 runs with a cost) |
| Findings on Spec: high / medium / low         | 13 / 52 / 124               | 3 / 15 / 32                 |
| Findings on Standards: high / medium / low    | 0 / 28 / 218                | 0 / 9 / 64                  |
| Findings without an axis: high / medium / low | none                        | 6 / 41 / 138                |

## How to read it

- **Compare with factory A.** Its runs all used the two axes and have gate records. Factory B recorded gates only on its last few runs, and many of its reviews are from before the axes.
- Factory A's figures cover two days of runs on one repository. A difference of a few reviews is noise.
- No stored finding says whether it was about security, since the axis did not exist. Task 4.3 can compare how many findings block and what they cost, not how many security problems were missed before.
