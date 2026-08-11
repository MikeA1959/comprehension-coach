import { anthropic } from '@/lib/anthropic';
import { NextResponse } from 'next/server';

const REHEARSAL_SYSTEM_PROMPT = `You check whether a child's spoken rehearsal correctly
captures a multi-step instruction.

Grading rules:
- Levels 1-3: expect near-exact wording and correct order.
- Levels 4-10: paraphrasing is expected; judge on whether the meaning and
  all required actions are present, in a workable order.

"feedback" must be a short encouraging sentence that does NOT promise or
imply any action the app itself doesn't already take (e.g. don't say things
like "let's listen to it again" or "I'll repeat it" - the app decides
separately whether to replay the instruction). Keep feedback focused on
encouragement and, if incorrect, a general steer (specifics belong in
missed_elements instead).

"missed_elements" should list, specifically and concretely, exactly which
word(s) or step(s) were wrong or missing and (where useful) what they should
have been instead - this is shown to the child verbatim if they ask "which
word was wrong", so it must stand alone and make sense out of context.

Respond with JSON only:
{ "correct": true/false, "feedback": "one short encouraging sentence", "missed_elements": ["specific, standalone description of what was wrong, e.g. \\"you said 'yourself' instead of 'your foot'\\""] }`;

const QUIZ_SYSTEM_PROMPT = `You check whether a child's answer to a quiz question is correct.

Grading rules:
- Levels 1-3: the answer should clearly state the key fact; minor wording
  differences are fine as long as the core fact is right.
- Levels 4-10: paraphrasing and partial explanations are expected; judge on
  whether the substance of the correct answer is present and not
  contradicted.
- Be lenient about phrasing, capitalization, and extra detail; be strict
  about whether the actual correct fact/choice was given.

"feedback" must be a short encouraging sentence that does NOT promise or
imply any action the app itself doesn't already take (e.g. don't say "let's
try that again" - the app decides separately what happens next). Keep
feedback focused on encouragement and a general steer if wrong.

"missed_elements" should state, specifically and standalone, what the
correct answer actually was and briefly why the child's answer didn't match
- this is shown to the child verbatim if they ask "what was the right
answer" or "which one was wrong", so it must make sense out of context.

Respond with JSON only:
{ "correct": true/false, "feedback": "one short encouraging sentence", "missed_elements": ["e.g. \\"The correct answer was X - you said Y, which is not quite right because...\\""] }`;

function extractJson(response) {
  const textBlocks = (response.content || []).filter((b) => b.type === 'text');
  const textBlock = textBlocks[textBlocks.length - 1];
  if (!textBlock) return null;

  let rawText = textBlock.text.trim();
  if (rawText.startsWith('```')) {
    rawText = rawText.replace(/^```(json)?/, '').replace(/```$/, '').trim();
  }
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start !== -1 && end !== -1) {
    rawText = rawText.slice(start, end + 1);
  }
  return JSON.parse(rawText);
}

export async function POST(request) {
  try {
    const { level, mode = 'rehearsal', instructionText, question, answer, childResponse } =
      await request.json();

    const system = mode === 'quiz' ? QUIZ_SYSTEM_PROMPT : REHEARSAL_SYSTEM_PROMPT;
    const userContent =
      mode === 'quiz'
        ? `Level: ${level}\nQuestion: ${question}\nCorrect answer: ${answer}\nChild's answer: ${childResponse}`
        : `Level: ${level}\nTarget instruction: ${instructionText}\nChild's response: ${childResponse}`;

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 1024,
      system,
      messages: [{ role: 'user', content: userContent }],
    });

    const result = extractJson(response);
    if (!result) {
      return NextResponse.json({ error: 'No text block in Claude response' }, { status: 500 });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error('evaluate error:', err);
    return NextResponse.json({ error: err.message || 'Unknown server error' }, { status: 500 });
  }
}
