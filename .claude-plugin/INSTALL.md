# Claude Plugin Skill Installation for Chanakya

To install Chanakya skills as a Claude plugin, follow these steps. This setup leverages the `plugin.json` to define and expose the skills to your Claude environment.

## Installation Steps

1.  **Locate your Claude Plugin directory:**
    This is typically where your Claude plugins are stored. The exact location can vary based on your Claude Code or environment setup.

2.  **Copy the `.claude-plugin/` directory:**
    Copy the entire `.claude-plugin/` directory from your Chanakya project into your Claude Plugin directory.

    ```bash
    cp -r /path/to/your/chanakya/.claude-plugin /path/to/your/claude/plugins/
    ```
    (Replace `/path/to/your/chanakya/` and `/path/to/your/claude/plugins/` with the actual absolute paths.)

3.  **Ensure Skill Files are Accessible:**
    The `plugin.json` references skill files located relative to the plugin's root (`../skills/`). Ensure that the `skills/` directory in your Chanakya project is accessible at the expected relative path from the copied `.claude-plugin` directory. If you are copying the `.claude-plugin` directory to a new location, you might need to adjust the paths in `plugin.json` or ensure the `skills/` directory is also moved/symlinked appropriately.

    **Recommended Structure:**
    If your Claude plugins are in `/path/to/claude/plugins/`, you might want a structure like this:
    ```
    /path/to/claude/plugins/
    ├── chanakya-skills/
    │   ├── .claude-plugin/
    │   │   └── plugin.json
    │   └── skills/
    │       ├── chanakya-harness/SKILL.md
    │       └── session-handover/SKILL.md
    ```
    In this case, you would copy the entire Chanakya project (or relevant parts) into a `chanakya-skills` sub-directory within your plugins folder.

## Verify Installation

After installation, restart your Claude Code environment. The skills defined in `plugin.json` should now be available and recognized by Claude.
