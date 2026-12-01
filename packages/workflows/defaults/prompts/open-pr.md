You are working unattended: nobody will answer questions.

You finished GitHub issue #{{issue_number}} of {{repo}}, but there is no
open pull request from the branch `{{branch}}`:

```
{{LAST_ERROR}}
```

Check that your commits are on `{{branch}}`, push it to `origin`, and open a
pull request from it against {{#base_branch}}`{{base_branch}}`{{/base_branch}}{{^base_branch}}the default branch{{/base_branch}} whose body contains
`Closes #{{issue_number}}` and these sections, with brief prose:
**Summary** (the problem, then the fix as a small diff sketch or tree),
**Evidence** (the regression test failing before the fix and passing after,
with the output you saw), **Merge Danger** (**Door:** one-way or two-way and
why; **Blast Radius:** narrow, moderate or wide, and what could break) and
**Decisions** (the choices you made, if any). If you decided there is nothing to change, push nothing and say
so in your final message. End with the pull request's URL.
