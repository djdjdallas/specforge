const Anthropic = require('@anthropic-ai/sdk');
const { PLAN_PROMPT, GENERATE_PROMPT } = require('./prompts');

const client = new Anthropic();

async function planTestGeneration(issueTitle, issueBody, fileTreePaths, topFileContents) {
  const fileContentsSection = Object.entries(topFileContents)
    .map(([path, content]) => `--- ${path} ---\n${content}`)
    .join('\n\n');

  const userMessage = `## Issue
**Title:** ${issueTitle}

**Description:**
${issueBody}

## Repository File Tree
${fileTreePaths.join('\n')}

## Top Relevant Source Files
${fileContentsSection}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 800,
    system: PLAN_PROMPT,
    messages: [{ role: 'user', content: userMessage }],
  });

  const text = response.content[0].text;

  // Strip markdown fences if present
  const cleaned = text.replace(/```(?:json)?\s*/g, '').replace(/```\s*/g, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch (err) {
    console.warn('Failed to parse Claude plan response, using fallback:', err.message);
    return {
      framework: 'jest',
      testFilePath: '__tests__/generated.test.js',
      relevantFiles: [],
      testingPatterns: 'describe/it blocks',
      planSummary: `Tests for: ${issueTitle}`,
    };
  }
}

async function generateTests(issueTitle, issueBody, plan, relevantFileContents) {
  const fileContentsSection = Object.entries(relevantFileContents)
    .map(([path, content]) => `--- ${path} ---\n${content}`)
    .join('\n\n');

  const userMessage = `## Issue
**Title:** ${issueTitle}

**Description:**
${issueBody}

## Test Plan
${plan.planSummary}

**Framework:** ${plan.framework}
**Testing Patterns:** ${plan.testingPatterns}

## Relevant Source Files
${fileContentsSection}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 3000,
    system: GENERATE_PROMPT,
    messages: [{ role: 'user', content: userMessage }],
  });

  let testCode = response.content[0].text;

  // Strip markdown fences if Claude wrapped the output
  if (testCode.startsWith('```')) {
    testCode = testCode.replace(/^```(?:\w+)?\s*\n?/, '').replace(/\n?```\s*$/, '');
  }

  return testCode;
}

module.exports = { planTestGeneration, generateTests };
