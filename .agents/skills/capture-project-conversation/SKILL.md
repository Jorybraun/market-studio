---
name: capture-project-conversation
description: "Save a requested project conversation privately and maintain a dated decision log, corrections, open questions, and linked work orders. Use when asked to capture a design discussion, segment a voice transcript, remember product decisions, or record a project handoff."
---

# Capture Project Conversation

Use the active project's existing decision log and task tracker. In Market Studio these are `product/RESEARCH_SYSTEM.md` and `TICKETS.md`. Preserve unrelated work. Keep the user's own choices separate from the assistant's recommendations.

## Capture the conversation

- Use the provided conversation or the user-designated thread. Where available, read that thread through the Codex app with outputs disabled. Page through turns and item cursors. Select only visible user and assistant conversation. Exclude tools, hidden context, reasoning, system messages, injected instructions, and background jobs.
- In a voice handoff use the transcript delta. Repeated prefixes are overlapping windows. Keep one chronological copy, preserve interruptions and corrections, and skip continuity wrappers. Never reconstruct inaudible words. Distinguish meeting notes from an actual transcript.
- When a private copy is requested, save the available project dialogue outside the repository in a user-only local directory. Use restrictive file permissions. Do not include secrets, unrelated bystander speech or attachments. Use stable source IDs for incremental capture. Label partial transcripts and redactions. Keep raw content out of shared logs and exports.
- This skill runs when invoked. It does not listen to audio, record background conversations, recover inaccessible turns or authorize external messages.

## Update the project

1. Compare new material with the latest dated decisions before editing. Segment by topic and capture meaningful corrections even if the user later returns to an earlier subject.
2. For each change record the date, desired outcome, responsible role, affected work order, observable acceptance check, and what remains open. A question or an example alone does not establish an instruction. Mark a superseded decision explicitly.
3. Add a scoped work order when authorized. Never imply a tracker issue was created unless verified. Preserve the project's approval and test boundaries.
4. Confirm file permissions, verify the archive is excluded from Git, check links and inspect the diff. On repeat invocation skip already recorded items. Report which parts are a summary, which turns were available and where the user can open the record.
