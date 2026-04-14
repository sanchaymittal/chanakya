# Claude Code Skill Installation for Chanakya

To enable Chanakya skills in Claude Code, you need to either directly copy the skill files or create symlinks to them within your Claude Code environment's skill directory.

## Option 1: Symlinking (Recommended for Development)

This method allows your Claude Code environment to use the Chanakya skills directly from their source location, making updates easier.

1.  **Locate your Claude Code skills directory:**
    This is typically `~/.claude/skills/` or a custom path configured in your Claude Code settings.

2.  **Create symlinks for each skill:**
    For each Chanakya skill (e.g., `chanakya-harness`, `session-handover`), create a symbolic link from its location in the Chanakya project to your Claude Code skills directory.

    Example for `chanakya-harness`:
    ```bash
    ln -s /path/to/your/chanakya/skills/chanakya-harness ~/.claude/skills/chanakya-harness
    ```

    Example for `session-handover`:
    ```bash
    ln -s /path/to/your/chanakya/skills/session-handover ~/.claude/skills/session-handover
    ```
    (Replace `/path/to/your/chanakya/` with the actual absolute path to your Chanakya project.)

## Option 2: Copying Files

You can also directly copy the skill directories into your Claude Code skills directory. This is simpler but requires manual updates when Chanakya skills are changed.

1.  **Locate your Claude Code skills directory:**
    This is typically `~/.claude/skills/`.

2.  **Copy skill directories:**
    ```bash
    cp -r /path/to/your/chanakya/skills/chanakya-harness ~/.claude/skills/
    cp -r /path/to/your/chanakya/skills/session-handover ~/.claude/skills/
    ```
    (Replace `/path/to/your/chanakya/` with the actual absolute path to your Chanakya project.)

## Verify Installation

After installation, restart Claude Code. The skills should now be available for use. You can check their availability within Claude Code's skill management interface.
