#!/bin/bash
# Auto-commit + push for /home/bad/deathadder, self-removes from cron after STOP_AT.
REPO=/home/bad/deathadder
STOP_AT=1779627174
LOG=$REPO/auto-push.log
TS=$(date -Iseconds)

NOW=$(date +%s)
if [ "$NOW" -ge "$STOP_AT" ]; then
    crontab -l 2>/dev/null | grep -v 'deathadder/auto-push.sh' | crontab -
    echo "[$TS] stop time reached, cron entry removed" >> "$LOG"
    exit 0
fi

export HOME=/home/bad
export PATH=/usr/bin:/bin
cd "$REPO" || { echo "[$TS] cd failed" >> "$LOG"; exit 1; }

# Only commit if working tree has changes (tracked, staged, or untracked)
if ! git diff --quiet HEAD 2>/dev/null || [ -n "$(git ls-files --others --exclude-standard)" ]; then
    git add -A
    git -c user.name=Badkirked -c user.email=Badkirked@users.noreply.github.com commit -q -m "auto: $TS"
    COMMIT="committed"
else
    COMMIT="no-changes"
fi

PUSH=$(git push origin main 2>&1 | tail -1)
echo "[$TS] $COMMIT | push: $PUSH" >> "$LOG"
