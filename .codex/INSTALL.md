# Codex Skill Installation for Chanakya

This document outlines how to install Chanakya skills for use with Codex. Codex expects skills to be available in a specific directory structure.

## Installation Steps

1.  **Locate your Codex skills directory:**
    This is usually `~/.codex/skills/` or a similar path. You can often find this in your Codex configuration.

2.  **Create a dedicated directory for Chanakya skills:**
    It's recommended to keep Chanakya skills organized within their own directory inside the Codex skills folder.
    ```bash
    mkdir -p ~/.codex/skills/chanakya
    ```

3.  **Symlink or copy Chanakya skill directories:**
    For each Chanakya skill, create a symbolic link or copy the skill directory into the newly created `~/.codex/skills/chanakya/` directory.

    **Option A: Symlinking (Recommended for Development)**
    ```bash
    ln -s /path/to/your/chanakya/skills/chanakya-harness ~/.codex/skills/chanakya/chanakya-harness
    ln -s /path/to/your/chanakya/skills/session-handover ~/.codex/skills/chanakya/session-handover
    ```
    (Replace `/path/to/your/chanakya/` with the actual absolute path to your Chanakya project.)

    **Option B: Copying Files**
    ```bash
    cp -r /path/to/your/chanakya/skills/chanakya-harness ~/.codex/skills/chanakya/
    cp -r /path/to/your/chanakya/skills/session-handover ~/.codex/skills/chanakya/
    ```

## Verify Installation

After placing the skill files, restart Codex. The Chanakya skills should now be discoverable and usable within your Codex environment. Consult your Codex documentation for how to manage and activate skills.
