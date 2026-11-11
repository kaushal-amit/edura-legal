# Sources, mentions and filters

Ground an answer in your own documents or in public legal sources.

## Choose sources

Open **Sources** in the prompt box to pick knowledge sources (for example SEC EDGAR, EUR-Lex, CourtListener, eCFR, UK legislation and web search), up to two Vault projects, or specific files inside a project. Leave everything empty to let the assistant decide.

## Mention with @

Type **@** in the prompt box to open the mention menu. It lists custom agents, Vault projects, files and knowledge sources. Choosing a project, file or source adds it to the query as a chip under the prompt; remove a chip with its x button. Choosing a custom agent starts that agent with the thread context.

## Saved source filters

A saved filter narrows a knowledge source every time you use it, for example a court and a date range for CourtListener, form types such as 10-K and 8-K for EDGAR, or a list of domains for web search.

1. Select a knowledge source, then open the **Filter** chip that appears under the prompt.
2. Choose **Manage filters** and create a filter with a name and its values.
3. Mark one filter as the **default** for that source. The default is applied automatically whenever the source is selected.

You can pick a different filter, or none, for a single question from the same chip. The Work disclosure under each answer shows which filter was applied.

## Web search notice

The first time you select web search in a session, Edura reminds you not to include confidential client information in prompts that use the open web. Admins can turn this notice off in Settings.
