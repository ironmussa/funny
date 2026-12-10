#!/bin/sh
# Pre-push fallow audit of the pushed commits; the logic, shared with the
# pre-commit audit of the staged changes, is in scripts/git-hooks/fallow-audit.sh.
# Git passes the pushed refs on stdin, which that script reads.
exec sh scripts/git-hooks/fallow-audit.sh
