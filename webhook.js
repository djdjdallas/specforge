const { fetchIssue, fetchRepoTree, fetchFileContent, createBranch, commitFile, createMR, postIssueComment, getDefaultBranch } = require('./gitlab');
const { planTestGeneration, generateTests } = require('./claude');
const { extractKeywords, scoreFileRelevance, guessTestOutputPath } = require('./utils');

// Tracks in-flight jobs to prevent duplicate processing
const inFlight = new Set();

function webhookHandler(req, res) {
  const token = req.headers['x-gitlab-token'];
  if (token !== process.env.WEBHOOK_SECRET) {
    console.warn('Webhook rejected: invalid token');
    return res.status(403).json({ error: 'Invalid token' });
  }

  // Return 200 immediately — GitLab retries on slow responses
  res.status(200).json({ received: true });

  const body = req.body;

  if (body.object_kind !== 'issue') {
    return;
  }

  // Check if "specforge" label was just added
  if (!body.changes || !body.changes.labels) {
    return;
  }

  const currentLabels = (body.changes.labels.current || []).map(l => l.title.toLowerCase());
  const previousLabels = (body.changes.labels.previous || []).map(l => l.title.toLowerCase());

  if (!currentLabels.includes('specforge') || previousLabels.includes('specforge')) {
    return;
  }

  const issue = body.object_attributes;

  // Guard: object_attributes must exist and have an iid
  if (!issue || !issue.iid) {
    console.warn('Issue event missing object_attributes.iid — skipping');
    return;
  }

  const projectId = body.project.id;

  orchestrate(issue, projectId).catch(err => {
    console.error(`SpecForge orchestration failed for issue #${issue.iid}:`, err.message);
  });
}

async function orchestrate(issue, projectId) {
  const jobKey = `${projectId}-${issue.iid}`;

  if (inFlight.has(jobKey)) {
    console.log(`Job ${jobKey} already in flight — skipping duplicate`);
    return;
  }

  inFlight.add(jobKey);

  try {
    console.log(`SpecForge triggered for issue #${issue.iid}: ${issue.title}`);

    // Detect the repo's default branch (could be main, master, or anything else)
    const defaultBranch = await getDefaultBranch(projectId);
    console.log(`Default branch: ${defaultBranch}`);

    // Fetch full issue details
    const fullIssue = await fetchIssue(projectId, issue.iid);

    // Fetch repo file tree using the correct default branch
    const fileTree = await fetchRepoTree(projectId, defaultBranch);

    // Score and rank files by relevance
    const keywords = extractKeywords(`${fullIssue.title} ${fullIssue.description || ''}`);
    const scoredFiles = fileTree
      .map(file => ({ ...file, score: scoreFileRelevance(file.path, keywords) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);

    console.log(`Top candidates: ${scoredFiles.map(f => `${f.path} (${f.score})`).join(', ')}`);

    // Fetch contents of top 10 candidates in parallel
    const fileContents = {};
    const fetchResults = await Promise.all(
      scoredFiles.map(async file => {
        try {
          const content = await fetchFileContent(projectId, file.path, defaultBranch);
          return { path: file.path, content };
        } catch (err) {
          console.warn(`Could not fetch ${file.path}: ${err.message}`);
          return { path: file.path, content: null };
        }
      })
    );

    for (const result of fetchResults) {
      if (result.content) {
        fileContents[result.path] = result.content;
      }
    }

    // Top 3 file contents for planning
    const top3Contents = {};
    for (const file of scoredFiles.slice(0, 3)) {
      if (fileContents[file.path]) {
        top3Contents[file.path] = fileContents[file.path];
      }
    }

    // Stage 1: Plan test generation
    const plan = await planTestGeneration(
      fullIssue.title,
      fullIssue.description || '',
      fileTree.map(f => f.path),
      top3Contents
    );
    console.log('Test plan:', JSON.stringify(plan, null, 2));

    // Fetch any relevant files from the plan that we haven't fetched yet
    if (plan.relevantFiles && Array.isArray(plan.relevantFiles)) {
      const missingFiles = plan.relevantFiles.filter(f => !fileContents[f]);
      if (missingFiles.length > 0) {
        const extraResults = await Promise.all(
          missingFiles.map(async filePath => {
            try {
              const content = await fetchFileContent(projectId, filePath, defaultBranch);
              return { path: filePath, content };
            } catch (err) {
              console.warn(`Could not fetch plan file ${filePath}: ${err.message}`);
              return { path: filePath, content: null };
            }
          })
        );
        for (const result of extraResults) {
          if (result.content) {
            fileContents[result.path] = result.content;
          }
        }
      }
    }

    // Gather all relevant file contents for generation
    const relevantContents = {};
    const relevantPaths = plan.relevantFiles || Object.keys(top3Contents);
    for (const filePath of relevantPaths) {
      if (fileContents[filePath]) {
        relevantContents[filePath] = fileContents[filePath];
      }
    }

    // Stage 2: Generate tests
    const testCode = await generateTests(
      fullIssue.title,
      fullIssue.description || '',
      plan,
      relevantContents
    );

    // Determine test file path
    const firstRelevant = relevantPaths[0] || 'src/index.js';
    let testFilePath = guessTestOutputPath(firstRelevant, plan.framework);
    if (plan.testFilePath) {
      testFilePath = plan.testFilePath;
    }

    // Create branch
    const branchName = `specforge/issue-${issue.iid}`;
    await createBranch(projectId, branchName, defaultBranch);

    // Commit test file
    const commitMessage = `test: add SpecForge generated tests for issue #${issue.iid}`;
    await commitFile(projectId, branchName, testFilePath, testCode, commitMessage);

    // Map detected framework to its run command
    const RUN_COMMANDS = {
      jest:      'npm test',
      mocha:     'npm test',
      vitest:    'npm run test',
      pytest:    'pytest',
      rspec:     'bundle exec rspec',
      'go test': 'go test ./...',
      go:        'go test ./...',
    };

    const runCommand = RUN_COMMANDS[(plan.framework || '').toLowerCase()] || 'npm test';

    // Create merge request
    const mrTitle = `test: SpecForge tests for #${issue.iid} - ${fullIssue.title}`;
    const mrDescription = `## SpecForge Generated Tests

Automatically generated test suite for issue #${issue.iid}.

### What was generated
${plan.planSummary}

### Framework detected
${plan.framework}

### To run
\`${runCommand}\`

Closes #${issue.iid}`;

    const mr = await createMR(projectId, branchName, issue.iid, mrTitle, mrDescription, defaultBranch);

    // Post comment on the issue
    const comment = `## SpecForge has generated your tests

I analyzed this issue and created a test suite for it.

**Merge Request:** ${mr.web_url}
**Test file:** \`${testFilePath}\`
**Framework:** ${plan.framework}
**Coverage plan:** ${plan.planSummary}

Review the MR, run the tests, and adjust as needed.
*Powered by SpecForge + Claude*`;

    await postIssueComment(projectId, issue.iid, comment);

    console.log(`SpecForge completed for issue #${issue.iid}. MR: ${mr.web_url}`);
  } finally {
    // Always clean up, even if the job throws
    inFlight.delete(jobKey);
  }
}

module.exports = { webhookHandler };
