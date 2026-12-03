# 6.0.0 Data Guide

[简体中文](UPGRADE_TO_6.zh-CN.md)

Version 6.0.0 does not support old data. Previous configuration references, unfinished tasks, databases, and full backups are not migrated. Automatic conversation v3 → v4 upgrades have also been removed.

Quit the application, keep your original backup, and start with an empty data directory. The default is `~/.anas`; use `--data-dir <directory>` to select another empty directory. Anas does not automatically delete or convert the original data. Do not copy the old `config/` or `db/` into the new directory.

Configure models and projects again in the application. Standard skills, tools, experts, subagents, and plugins can be imported again if their packages match the current definitions. New host registrations are created; old references are not transferred.

Current database formats are catalog v2, conversations v4, and separate memory v1. New data still supports backup, restore, explicit repair, and crash recovery. Old-format backups cannot be restored. Repair preserves original material but does not upgrade historical formats.
