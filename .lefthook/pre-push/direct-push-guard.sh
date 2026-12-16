#!/bin/sh
# Pre-push guard for a direct push to master; the logic is in
# scripts/git-hooks/direct-push-guard.sh. Git passes the pushed refs on stdin,
# which that script reads.
exec sh scripts/git-hooks/direct-push-guard.sh
