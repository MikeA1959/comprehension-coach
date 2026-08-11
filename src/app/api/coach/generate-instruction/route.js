import { anthropic } from '@/lib/anthropic';
import { NextResponse } from 'next/server';

// Lets Claude look things up when a topic needs real, current, or regional
// facts (e.g. actual NSW driving test content) instead of inventing plausible
// -sounding but potentially wrong specifics. The model decides per-request
// whether a search is actually needed - simple topics won't trigger one.
const WEB_SEARCH_TOOL = { type: 'web_search_20250305', name: 'web_search' };

const REHEARSAL_SYSTEM_PROMPT = `You generate a single multi-step instruction for a children's
comprehension-training exercise. The topic may be a physical skill/drill
(e.g. soccer, dance, cooking) or a knowledge topic (e.g. science, history,
everyday facts). First decide which kind of topic it is, then shape every
chunk accordingly:
- Physical/skill topics: each chunk is an action the child should physically
  do.
- Knowledge/concept topics: each chunk is a single fact, observation, or step
  in a process, phrased as something the child should know and be able to
  explain back in their own words - do NOT invent a physical action to
  perform (e.g. do not turn "water evaporates" into "clap like evaporation").

If the topic references real-world facts you're not confident about
(regional rules, official test content, current events, specific
regulations, etc.), use the web_search tool to check before writing the
instruction - don't invent specifics that could be wrong.

Language guide by level (applies to whichever chunk type above is used):
- Levels 1-3: short, single-idea chunks. No connector words like "then" or
  "after".
- Levels 4-7: sequencing words allowed. Exactly one conditional
  ("if"/"unless") starting at level 6.
- Levels 8-10: each chunk is a "super-step" bundling together what would
  otherwise be 2-3 simpler chunks (e.g. one chunk covering "the water cycle
  moves from evaporation through condensation to precipitation" rather than
  three separate steps, or "get into position and check your footing"
  for a physical topic). Use more abstract terms and at least two
  conditionals.

You will always be told the exact number of chunks to produce. Produce
EXACTLY that many chunks, no more, no fewer.

"instruction_text" MUST be formed by concatenating the chunks in order
(joined with a single space), with no extra words, preambles, or framing
added. The child will only ever hear the individual chunks, never
instruction_text directly, so instruction_text must not contain anything
the chunks don't already say - it exists purely as a convenience field.

Never include violent, frightening, or age-inappropriate content.

If a "previous instruction to avoid" is given, that instruction was already
just used for this same topic and level. You MUST produce a genuinely
different instruction this time - different concrete actions/facts, not just
reworded synonyms of the same steps. Pick another valid, level-appropriate
angle on the topic. Only fall back to something close to the previous one if
the topic truly has no other reasonable option at that level.

Respond with a final message containing JSON only, no other text:
{ "instruction_text": "the chunks concatenated verbatim, in order", "chunks": ["chunk 1", "chunk 2"] }`;

const QUIZ_SYSTEM_PROMPT = `You generate a single quiz question for a comprehension-training
exercise on the given topic.

If the topic references a specific real-world exam, test, region, or
authoritative source (e.g. "NSW driving test", "a citizenship test",
"road rules in a specific place"), use the web_search tool to find genuinely
accurate, representative questions and correct answers for that real thing -
do not invent facts about regulated or official content. For general
knowledge topics you may draw on your own knowledge, but still search if
you're not confident of the facts.

Level guide:
- Levels 1-3: simple, direct recall questions with an obvious, short correct
  answer.
- Levels 4-7: questions that require a short explanation or applying a rule
  to a brief described scenario.
- Levels 8-10: multi-part or nuanced scenario questions, closely matching
  real exam difficulty, requiring judgement rather than simple recall.

Never include violent, frightening, or age-inappropriate content.

If a "previous question to avoid" is given, you MUST ask something
genuinely different this time, not a trivially reworded version of it.

Respond with a final message containing JSON only, no other text:
{ "question": "the quiz question, phrased naturally for the coach to read aloud", "answer": "the single correct answer, stated plainly and completely enough to grade against" }`;

// Deterministic chunk count per level, so Claude isn't left to pick (and
// default to) the smallest option in a range every time.
function chunkCountForLevel(level) {
  if (level <= 7) return level;       // level 1 -> 1 chunk ... level 7 -> 7 chunks
  return 3 + (level - 8);              // level 8 -> 3, level 9 -> 4, level 10 -> 5 "super-steps"
}

// When web_search is used, the response can contain several text blocks
// (intermediate commentary alongside search-result processing) before the
// final JSON answer - grab the LAST text block, not the first.
function extractJson(response) {
  const textBlocks = (response.content || []).filter((b) => b.type === 'text');
  const textBlock = textBlocks[textBlocks.length - 1];
  if (!textBlock) return null;

  let rawText = textBlock.text.trim();
  if (rawText.startsWith('```')) {
    rawText = rawText.replace(/^```(json)?/, '').replace(/```$/, '').trim();
  }
  // In case the model added any stray prose before/after the JSON object.
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start !== -1 && end !== -1) {
    rawText = rawText.slice(start, end + 1);
  }
  return JSON.parse(rawText);
}

export async function POST(request) {
  try {
    const { topic, level, mode = 'rehearsal', avoidInstruction, avoidQuestion } = await request.json();

    if (mode === 'quiz') {
      const userContent = avoidQuestion
        ? `Topic: ${topic}\nLevel: ${level}\nPrevious question to avoid repeating: ${avoidQuestion}`
        : `Topic: ${topic}\nLevel: ${level}`;

      const response = await anthropic.messages.create({
        model: 'claude-sonnet-5',
        max_tokens: 2048,
        system: QUIZ_SYSTEM_PROMPT,
        tools: [WEB_SEARCH_TOOL],
        messages: [{ role: 'user', content: userContent }],
      });

      const result = extractJson(response);
      if (!result) {
        return NextResponse.json({ error: 'No text block in Claude response' }, { status: 500 });
      }
      return NextResponse.json(result);
    }

    const chunkCount = chunkCountForLevel(level);
    const userContent = avoidInstruction
      ? `Topic: ${topic}\nLevel: ${level}\nRequired chunk count: ${chunkCount}\nPrevious instruction to avoid: ${avoidInstruction}`
      : `Topic: ${topic}\nLevel: ${level}\nRequired chunk count: ${chunkCount}`;

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-5',
      max_tokens: 2048,
      system: REHEARSAL_SYSTEM_PROMPT,
      tools: [WEB_SEARCH_TOOL],
      messages: [{
        role: 'user',
        content: userContent,
      }],
    });

    const result = extractJson(response);
    if (!result) {
      return NextResponse.json({ error: 'No text block in Claude response' }, { status: 500 });
    }

    if (!Array.isArray(result.chunks) || result.chunks.length !== chunkCount) {
      console.warn(
        `Expected ${chunkCount} chunks for level ${level}, got ${result.chunks?.length}`,
      );
    }

    // Force instruction_text to exactly match what the child will actually
    // be told (the chunks, concatenated) rather than trusting the model to
    // have followed the "no extra framing" rule - this is what evaluate
    // grades against, so it must never contain words the child never heard.
    if (Array.isArray(result.chunks)) {
      result.instruction_text = result.chunks.join(' ');
    }

    return NextResponse.json(result);
  } catch (err) {
    console.error('generate-instruction error:', err);
    return NextResponse.json({ error: err.message || 'Unknown server error' }, { status: 500 });
  }
}
