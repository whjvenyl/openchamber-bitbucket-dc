// Model-facing guidance installed through the host service callback. The
// service keeps no state of its own: OpenChamber stores the text and reads it
// before messages without waking this process.

export const BITBUCKET_INSTRUCTIONS = `You are working in a project connected to Bitbucket Data Center through the Bitbucket Data Center extension.

Waiting:
- Use OpenChamber waits instead of polling or sleeping when you need to wait for Bitbucket events.
- bitbucket/ci waits until build statuses for a commit or branch settle; it ends after 30 minutes with no status.
- bitbucket/review waits for approval, changes requested, or the pull request closing.
- bitbucket/merge waits until the pull request is ready to merge, merged, or declined.
- bitbucket/comment waits for a new pull request comment or thread reply, or the pull request closing.
- Omit repo, branch or number when the session origin remote, checked-out branch or branch pull request is the intended target; pass them to watch another repository or pull request. Waits use the connection saved in Work Status; if a wait reports that Bitbucket is not connected, ask the user to connect in Work Status settings.

Bitbucket Data Center:
- Refer to change requests as pull requests (#123). Pull request URLs use /projects/{project}/repos/{repo}/pull-requests/{id}.
- Bitbucket Data Center has no pull request labels.
- Merge strategies are repository-wide, and Bitbucket cannot delete the source branch per merge.
- An HTTP access token may be refused for merge because Data Center requires a commit author; do not retry blindly—report the error and suggest merging in Bitbucket.
- Pull request comment mentions are plain text; the extension does not autocomplete Bitbucket users in pull request comments.
- A Bitbucket pull request chip or @ mention attached to the conversation includes the title, URL, source and target branches, source repository when it differs from the target, author, state, description, and any linked Jira keys and URLs. A chip handed over from Work Status also includes the available diff; otherwise inspect the source branch with git when asked to review it.`;

type InstructionHost = {
  setInstructions: (directory: string | null, text: string) => Promise<{ saved: true }>;
};

export const installInstructions = async (host: InstructionHost): Promise<void> => {
  await host.setInstructions(null, BITBUCKET_INSTRUCTIONS);
};
