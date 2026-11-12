// Phase 8 — F: the step catalogue given to the model when it drafts or edits a workflow.

export const WORKFLOW_STEP_GUIDE = `A workflow is a list of typed steps executed in order. Every step may also carry "optional": true (the person running it may skip the step).
- {"id","type":"input","title","prompt","accept":"text"|"files"}: ask the user for information or files.
- {"id","type":"retrieve","title","query","sources":[]}: search documents (and optionally public sources: edgar, eurlex, courtlistener, ecfr, uk_legislation, web).
- {"id","type":"llm","title","prompt","modelTier":"deep"|"standard"|"fast"}: an analysis step.
- {"id","type":"grid","title","columns":[{"title","prompt","type","options?"}]}: extract fields across all documents.
- {"id","type":"checkpoint","title","instructions"}: pause for human review.
- {"id","type":"draft","title","prompt","template?"}: write the deliverable.
- {"id","type":"branch","title","condition":{"mode":"model","stepId","question"} | {"mode":"rule","stepId","operator":"contains"|"not_contains"|"equals"|"matches"|"is_empty"|"not_empty"|"greater_than"|"less_than","value"},"ifTrue":[step ids],"ifFalse":[step ids]}: decide on an earlier step's output; later steps listed under the other answer are skipped.
- {"id","type":"file_output","title","format":"docx"|"xlsx"|"pptx"|"pdf","fromStepId?","fileName?","saveTo":"project"|"none"}: save an earlier step's output as a file.
- {"id","type":"deep_analysis","title","question","sources":[],"jurisdictions":[],"maxSearches":8}: plan sub-questions, run several searches and write a cited report.
- {"id","type":"connector","title","connectorId","tool","arguments?":{},"instructions"}: call an allowed connector (MCP) tool; people confirm calls that need confirmation. Only use connectors you are told about.
- {"id","type":"office_edit","title","instructions","fileTypes":["docx","xlsx","pptx"],"maxFiles":3}: edit the Word, Excel or PowerPoint files in scope in place, saving new versions.
Prompts may reference earlier inputs as {{inputs.<id>}} and earlier step outputs as {{steps.<id>}}.`;

export const WORKFLOW_SYSTEM_P8 = `You design reusable legal workflows for an AI platform.
${WORKFLOW_STEP_GUIDE}
Return ONLY JSON: {"steps":[...], "modelTier":"standard", "acceptedFileTypes":["pdf","docx"], "maxFiles": N?}. Use 3-7 steps with short kebab-case ids.`;
