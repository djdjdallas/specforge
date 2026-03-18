const axios = require('axios');

const GITLAB_API = 'https://gitlab.com/api/v4';
const FILTERED_DIRS = ['node_modules', '.git', 'dist', 'build', 'coverage'];
const FILTERED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.eot', '.otf'];
const FILTERED_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'Gemfile.lock', 'poetry.lock', 'composer.lock'];

function headers() {
  return { 'PRIVATE-TOKEN': process.env.GITLAB_TOKEN };
}

async function fetchIssue(projectId, issueIid) {
  const res = await axios.get(
    `${GITLAB_API}/projects/${projectId}/issues/${issueIid}`,
    { headers: headers() }
  );
  return {
    title: res.data.title,
    description: res.data.description,
    labels: res.data.labels,
    webUrl: res.data.web_url,
  };
}

async function fetchRepoTree(projectId, ref = 'main') {
  const res = await axios.get(
    `${GITLAB_API}/projects/${projectId}/repository/tree`,
    {
      headers: headers(),
      params: { recursive: true, per_page: 100, ref },
    }
  );

  return res.data
    .filter(entry => entry.type === 'blob')
    .filter(entry => {
      const parts = entry.path.split('/');
      return !parts.some(part => FILTERED_DIRS.includes(part));
    })
    .filter(entry => {
      const ext = '.' + entry.path.split('.').pop().toLowerCase();
      return !FILTERED_EXTENSIONS.includes(ext);
    })
    .filter(entry => {
      const filename = entry.path.split('/').pop();
      return !FILTERED_FILES.includes(filename);
    })
    .map(entry => ({ path: entry.path, type: entry.type }));
}

async function fetchFileContent(projectId, filePath, ref = 'main') {
  const encodedPath = encodeURIComponent(filePath);
  const res = await axios.get(
    `${GITLAB_API}/projects/${projectId}/repository/files/${encodedPath}/raw`,
    {
      headers: headers(),
      params: { ref },
      responseType: 'text',
    }
  );

  let content = res.data;
  const lines = content.split('\n');
  if (lines.length > 300) {
    content = lines.slice(0, 300).join('\n') + '\n// ... truncated (file has ' + lines.length + ' lines)';
  }
  return content;
}

async function createBranch(projectId, branchName, ref = 'main') {
  const res = await axios.post(
    `${GITLAB_API}/projects/${projectId}/repository/branches`,
    { branch: branchName, ref },
    { headers: headers() }
  );
  return res.data;
}

async function commitFile(projectId, branchName, filePath, content, commitMessage) {
  const res = await axios.post(
    `${GITLAB_API}/projects/${projectId}/repository/commits`,
    {
      branch: branchName,
      commit_message: commitMessage,
      actions: [
        {
          action: 'create',
          file_path: filePath,
          content,
        },
      ],
    },
    { headers: headers() }
  );
  return res.data;
}

async function createMR(projectId, branchName, issueIid, title, description) {
  const res = await axios.post(
    `${GITLAB_API}/projects/${projectId}/merge_requests`,
    {
      source_branch: branchName,
      target_branch: 'main',
      title,
      description,
      labels: 'specforge',
    },
    { headers: headers() }
  );
  return res.data;
}

async function postIssueComment(projectId, issueIid, body) {
  const res = await axios.post(
    `${GITLAB_API}/projects/${projectId}/issues/${issueIid}/notes`,
    { body },
    { headers: headers() }
  );
  return res.data;
}

module.exports = {
  fetchIssue,
  fetchRepoTree,
  fetchFileContent,
  createBranch,
  commitFile,
  createMR,
  postIssueComment,
};
