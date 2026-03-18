const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'to', 'for', 'in', 'of', 'and', 'or', 'not',
  'it', 'be', 'as', 'at', 'by', 'on', 'if', 'no', 'do', 'so', 'we',
  'he', 'she', 'my', 'up', 'am', 'me', 'us', 'that', 'this', 'with',
  'from', 'but', 'are', 'was', 'were', 'been', 'has', 'had', 'have',
  'will', 'can', 'may', 'its', 'all', 'any', 'our', 'who', 'what',
  'when', 'where', 'how', 'which', 'their', 'them', 'then', 'than',
  'should', 'would', 'could', 'does', 'did', 'done', 'each', 'every',
  'both', 'few', 'more', 'most', 'such', 'into', 'over', 'after',
  'before', 'between', 'under', 'about', 'because', 'while', 'also',
]);

const SOURCE_EXTENSIONS = new Set(['.js', '.py', '.rb', '.go', '.ts', '.tsx', '.jsx']);
const TEST_INDICATORS = ['test', 'spec', '__tests__', 'mock', '__mocks__'];

function extractKeywords(text) {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOP_WORDS.has(w));

  // Count frequency
  const freq = {};
  for (const word of words) {
    freq[word] = (freq[word] || 0) + 1;
  }

  // Sort by frequency descending, take top 15
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([word]) => word);
}

function scoreFileRelevance(filePath, keywords) {
  const lowerPath = filePath.toLowerCase();
  const segments = lowerPath.split(/[/\\.]/).filter(Boolean);

  let score = 0;

  // Count keyword matches in path segments
  for (const keyword of keywords) {
    for (const segment of segments) {
      if (segment.includes(keyword)) {
        score += 2;
      }
    }
  }

  // Bonus for source files
  const ext = '.' + filePath.split('.').pop().toLowerCase();
  if (SOURCE_EXTENSIONS.has(ext)) {
    score += 3;
  }

  // Penalty for test/spec files
  for (const indicator of TEST_INDICATORS) {
    if (lowerPath.includes(indicator)) {
      score -= 5;
      break;
    }
  }

  return score;
}

function guessTestOutputPath(sourceFilePath, framework) {
  const parts = sourceFilePath.split('/');
  const filename = parts.pop();
  const nameWithoutExt = filename.replace(/\.[^.]+$/, '');
  const ext = filename.split('.').pop();

  // Remove leading src/ or lib/ from directory path
  const dir = parts.filter(p => p !== 'src' && p !== 'lib').join('/');

  const normalizedFramework = (framework || '').toLowerCase();

  if (normalizedFramework === 'pytest') {
    const testName = `test_${nameWithoutExt}.py`;
    return dir ? `tests/${dir}/${testName}` : `tests/${testName}`;
  }

  if (normalizedFramework === 'rspec') {
    const testName = `${nameWithoutExt}_spec.rb`;
    return dir ? `spec/${dir}/${testName}` : `spec/${testName}`;
  }

  if (normalizedFramework === 'go test' || normalizedFramework === 'go') {
    const testName = `${nameWithoutExt}_test.go`;
    return dir ? `${dir}/${testName}` : testName;
  }

  // jest, mocha, vitest, or unknown — use __tests__/
  const testExt = ext || 'js';
  const testName = `${nameWithoutExt}.test.${testExt}`;
  return dir ? `__tests__/${dir}/${testName}` : `__tests__/${testName}`;
}

module.exports = { extractKeywords, scoreFileRelevance, guessTestOutputPath };
