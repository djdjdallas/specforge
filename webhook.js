const { fetchIssue, fetchRepoTree, fetchFileContent, createBranch, commitFile, createMR, postIssueComment } = require('./gitlab');
const { planTestGeneration, generateTests } = require('./claude');
const { extractKeywords, scoreFileRelevance, guessTestOutputPath } = require('./utils');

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
  const projectId = body.project.id;

  orchestrate(issue, projectId).catch(err => {
    console.error(`SpecForge orchestration failed for issue #${issue.iid}:`, err.message);
  });
}

async function orchestrate(issue, projectId) {
  console.log(`SpecForge triggered for issue #${issue.iid}: ${issue.title}`);

  // Fetch full issue details
  const fullIssue = await fetchIssue(projectId, issue.iid);

  // Fetch repo file tree
  const fileTree = await fetchRepoTree(projectId);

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
        const content = await fetchFileContent(projectId, file.path);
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
            const content = await fetchFileContent(projectId, filePath);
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
  await createBranch(projectId, branchName);

  // Commit test file
  const commitMessage = `test: add SpecForge generated tests for issue #${issue.iid}`;
  await commitFile(projectId, branchName, testFilePath, testCode, commitMessage);

  // Create merge request
  const mrTitle = `test: SpecForge tests for #${issue.iid} - ${fullIssue.title}`;
  const mrDescription = `## SpecForge Generated Tests

Automatically generated test suite for issue #${issue.iid}.

### What was generated
${plan.planSummary}

### Framework detected
${plan.framework}

### To run
\`npm test\` (or equivalent for your framework)

Closes #${issue.iid}`;

  const mr = await createMR(projectId, branchName, issue.iid, mrTitle, mrDescription);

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
}

module.exports = { webhookHandler };
