---
name: verify-pi-development
description: Verify Flowdeck's Pi development workflow with the real local Container and Gateway. Use when a change can affect checkout reuse, the root session, or the commands run in the target repository. Do not use for the demo workflows or for a prompt wording review.
---

# Verify Flowdeck Pi development

Use an operator-approved public test repository and a small task with a reviewable expected diff.
Do not authorize pushes, deployments, or changes to external resources as part of the task.
Check that Docker and the approved Cloudflare account and Gateway access are available before starting.
If a prerequisite is missing, report this verification as not run.

1. Follow the [local setup and credential procedure](../../../docs/development-sandbox.md#local-setup) to start the application at `http://127.0.0.1:4380`.
   Use only the local instance you started.
2. Select **Pi development**, enter the test repository URL and task, and start a run.
   Record its run ID and confirm that reload reopens the same waiting run without submitting a second turn.
3. Once implementation settles, resume explicitly.
   Verify from available operation records and Container inspection that verification uses the same run, root session, and checkout under `/workspace/project`.
   Do not infer reuse from a repeated session ID alone. The root session ID is scoped to its run.
4. Inspect the actual change and recorded commands.
   Verify that the target toolchain follows its project configuration and the normal cache-enabled checks pass where required by the task.
   Check the final diff independently. A completed run or a prompt containing the right instructions does not prove that the agent followed them.
5. Record the revision, run ID, observed command outcomes, final diff summary, and any observation that could not be made under `tmp/`.
   Omit credentials and private logs.
   Stop the local host you started and follow [workspace retention and cleanup](../../../docs/development-workflow-retention.md) for any remaining resources.
