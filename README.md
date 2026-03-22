# SpecForge

SpecForge is a GitLab-native agent that automatically generates test suites from issue specifications and opens them as merge requests. It turns your acceptance criteria into runnable tests before a single line of feature code is written.

## How It Works

1. A developer adds the `specforge` label to a GitLab issue
2. SpecForge receives the webhook, fetches the issue body and relevant source files from the repo
3. **Stage 1 — Plan:** Claude analyzes the issue and codebase to identify the test framework, relevant files, and testing patterns
4. **Stage 2 — Generate:** Claude writes a complete test suite covering happy paths and edge cases
5. SpecForge creates a branch, commits the test file, opens a merge request, and posts a summary comment on the issue

## Setup

### 1. Deploy to Google Cloud Run

```bash
# Build and push the container
gcloud builds submit --tag gcr.io/YOUR_PROJECT/specforge

# Deploy to Cloud Run
gcloud run deploy specforge \
  --image gcr.io/YOUR_PROJECT/specforge \
  --platform managed \
  --region us-central1 \
  --allow-unauthenticated \
  --max-instances 3 \
  --memory 512Mi \
  --set-env-vars "GITLAB_TOKEN=xxx,WEBHOOK_SECRET=xxx,ANTHROPIC_API_KEY=xxx"
```

### 2. Configure GitLab Webhook

1. Go to your GitLab project → **Settings → Webhooks**
2. Set the URL to your Cloud Run service URL + `/webhook`
3. Set the **Secret token** to match your `WEBHOOK_SECRET` env var
4. Under **Trigger**, check **Issues events**
5. Click **Add webhook**

### 3. Use It

Add the label `specforge` to any issue. SpecForge will analyze the issue, generate tests, and open an MR within a minute.

## Required Environment Variables

| Variable | Description |
|---|---|
| `GITLAB_TOKEN` | GitLab personal access token with `api` scope |
| `WEBHOOK_SECRET` | Secret token to verify webhook authenticity |
| `ANTHROPIC_API_KEY` | Anthropic API key for Claude |
| `PORT` | Server port (default: `3000`, Cloud Run uses `8080`) |

## Demo

> Add the `specforge` label to any issue in your GitLab project. Within a minute, SpecForge will open a merge request with a generated test suite and post a summary comment on the issue.

## Why Claude — Two-Stage Reasoning

SpecForge uses a two-stage approach with Claude:

1. **Planning stage** (`claude-sonnet-4-6`, 800 tokens): Analyzes the issue and codebase to determine the test framework, identify relevant source files, understand existing testing patterns, and outline what needs to be tested. This focused analysis prevents hallucinated imports and ensures the generated tests match the project's conventions.

2. **Generation stage** (`claude-sonnet-4-6`, 3000 tokens): Takes the plan and relevant source code to produce a complete, runnable test file. By separating planning from generation, the tests are grounded in the actual codebase rather than generic patterns.

## Constraints

- Stateless — no database required
- Fetches at most 10 source files per issue (files are ranked by relevance to the issue)
- Source files are truncated to 300 lines
- Returns 200 to GitLab immediately, processes asynchronously
