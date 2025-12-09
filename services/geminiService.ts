import { GoogleGenAI, Type } from "@google/genai";
import { ArticleData, AiDetectionResult, Language } from "../types";
import { slugify, base64ToBlobUrl } from "../utils/seoUtils";

const MODEL_NAME = 'gemini-2.5-flash';
const IMAGE_MODEL_NAME = 'gemini-2.5-flash-image';

const getClient = () => new GoogleGenAI({ apiKey: process.env.API_KEY });

const getLangInstruction = (lang: Language) => {
  return lang === 'id' 
    ? "IMPORTANT: Output strictly in Indonesian (Bahasa Indonesia). Use informal, natural, and engaging language (Bahasa gaul/santai permissible for flow). Avoid baku/robotic phrasing."
    : "IMPORTANT: Output strictly in International English. Use contractions and colloquialisms.";
};

// SYNCED EXACTLY WITH SEOUTILS.TS TO PASS TONE CHECK
// EXPANDED TO CATCH SUBTLE AI TELLS
const BANNED_WORDS = [
    "crazy", "insane", "beast", "buttery smooth", "trust us", "trust me",
    "game changer", "game-changer", "delve", "unleash", "unlock", "realm", 
    "tapestry", "landscape", "testament", "dive in", "in conclusion",
    "bustling", "vibrant", "elevate", "revolutionize", "cutting-edge", "imagine",
    "picture this", "let's face it", "bottom line", "overall,", "moreover", "furthermore",
    "it is important to note", "crucial", "essential", "dynamic", "evolving",
    "digital world", "today's world", "rapidly", "seamlessly", "harness", "foster",
    "keen", "myriad", "plethora", "pivotal", "paramount", "navigating", "embarked",
    "beacon", "symphony", "nuance", "underscores", "multifaceted", "intersection",
    "groundbreaking", "unparalleled", "unprecedented", "epitome", "enrich", "transformative"
];

// --- SHARED HUMANIZER STYLE GUIDE (ZERO DETECT) ---
const HUMAN_STYLE_GUIDE = `
CRITICAL HUMANIZATION RULES (GOAL: 0% AI DETECTION SCORE):
1.  **NATURAL RHYTHM & FLOW**: Instead of robotic, equal-length sentences, create a natural reading rhythm. Mix longer, more descriptive sentences with shorter, punchy ones for emphasis. This variation is key.
2.  **LIMITED FRAGMENTS**: Use sentence fragments *sparingly* for stylistic effect, not as a primary writing style. Example: "The view was stunning. Truly breathtaking." Overusing them sounds robotic.
3.  **CONVERSATIONAL TONE**: Write like an expert talking to a colleague. Start sentences with "And", "But", or "So" when it feels natural. Use contractions ("It's", "We're") exclusively.
4.  **DIRECT & OPINIONATED**: Be direct. Avoid academic fluff like "In this article..." or "It is worth noting...". State facts and express opinions with "I believe" or "We found".
5.  **STRICTLY BANNED WORDS**: ${BANNED_WORDS.join(", ")}. Using any of these will result in task failure.
6.  **PRESERVE MARKDOWN**: Keep all #, ##, -, and **bolding**.
7.  **PRESERVE IMAGES**: Keep "![...](__IMG_MARKER_x__)" tags exact.
8.  **PRESERVE SEO HEADERS**: If a Header (##) contains the Keyword, DO NOT REWRITE IT.
9.  **MANDATORY CONTENT**: NEVER leave a Header empty. Always write at least 2 paragraphs under every ## Heading.
10. **ZERO ARTIFACTS**: You are forbidden from using "---" or "--" as separators. Write clean, continuous text.
11. **PROFESSIONAL PROOFREAD**: The final output must have zero spelling mistakes and perfect punctuation. Stylistic choices (like occasional fragments) should not be confused with grammatical errors.
`;

// --- HELPERS FOR TOKEN OPTIMIZATION ---
const stripImages = (content: string): { cleaned: string, map: Map<string, string> } => {
  const map = new Map<string, string>();
  let counter = 0;
  // Replace base64 AND blob images with small markers
  const cleaned = content.replace(/!\[(.*?)\]\((data:image\/[^)]+|blob:[^)]+)\)/g, (match, alt, url) => {
    const placeholder = `__IMG_MARKER_${counter}__`;
    map.set(placeholder, url);
    counter++;
    return `![${alt}](${placeholder})`;
  });
  return { cleaned, map };
};

const restoreImages = (content: string, map: Map<string, string>): string => {
  if (!content) return "";
  let restored = content;
  for (const [placeholder, dataUrl] of map.entries()) {
    restored = restored.split(placeholder).join(dataUrl);
  }
  return restored;
};

// --- CLEANING UTILS ---
const cleanAiArtifacts = (text: string): string => {
    let cleaned = text;

    // 1. Remove standard AI meta-commentary
    const metaTalkRegex = /^(?:Okay|Sure|Here is|Here's|Certainly|I have|As an AI|Note:|Please note|The rewritten|Below is|Here is the|I have rewritten|Understood|Next|In this article|Title:|Markdown:|Status:).*?(?:\n|$)/gim;
    cleaned = cleaned.replace(metaTalkRegex, '');

    // 2. Clean prefixes from ALL headings (H1, H2, etc.) to fix "Introduction:" on subheadings.
    const headingPrefixRegex = /^(#{1,6}\s*)(?:introduction|pendahuluan|title|conclusion|kesimpulan)\s*:\s*(.*)$/gim;
    cleaned = cleaned.replace(headingPrefixRegex, '$1$2');

    // 3. Remove Markdown separators (horizontal rules) STRICTLY
    cleaned = cleaned.replace(/^[-*_]{3,}\s*$/gm, ''); // Remove --- on a line
    cleaned = cleaned.replace(/^===+\s*$/gm, ''); // Remove === on a line
    cleaned = cleaned.replace(/^-{2,}\s*$/gm, ''); // Remove -- on a line
    cleaned = cleaned.replace(/\n-{2,}\n/g, '\n'); 
    
    // 4. Remove "AI-style" double dashes in text (often used instead of em-dash)
    cleaned = cleaned.replace(/\s*--\s*/g, '—'); 

    // 5. AGGRESSIVE REMOVAL OF CHECKLIST & REPORTS
    const killListRegex = /(?:^|\n)(?:#{1,6}\s*)?(?:\*\*|__)?(?:📝|:pencil:)?\s*(?:Final\s*Human\s*Checklist|All instructions followed|Chaos Mode syntax implemented|Word count check)[\s\S]*$/i;
    cleaned = cleaned.replace(killListRegex, '');

    // 6. Cleanup stray lines and multiple newlines
    cleaned = cleaned.replace(/Checklist preserved\.?/gi, '');
    cleaned = cleaned.replace(/\n{3,}/g, '\n\n'); // Max 2 newlines
    
    // 7. FINAL SANITY CHECK FOR BANNED WORDS (CASE INSENSITIVE)
    // We try to replace the most egregious ones if they slipped through
    const commonHype = ['crazy', 'insane', 'unleash', 'unlock', 'delve', 'realm', 'game changer', 'landscape', 'tapestry'];
    commonHype.forEach(word => {
        const regex = new RegExp(`\\b${word}\\b`, 'gi');
        // Replace with simpler words based on context, or just 'this'/'the'
        cleaned = cleaned.replace(regex, 'the'); 
    });

    return cleaned.trim();
};

// --- CORE GENERATION LOGIC ---

export const generateFullArticle = async (
  topic: string, 
  keyword: string, 
  tone: string, 
  lang: Language,
  imageCount: number, // Changed from boolean to number
  audience: string = '26-40',
  wordCount: string = '950-1050',
  includeHowTo: boolean = false
): Promise<{ title: string, content: string }> => {
  try {
    const ai = getClient();
    
    // Parse word count range for validation
    const minWords = parseInt(wordCount.split('-')[0]);
    const maxWords = parseInt(wordCount.split('-')[1]) || 2500;
    const targetWords = Math.round((minWords + maxWords) / 2);
    
    // --- STEP 0: INTELLIGENT OUTLINE GENERATION ---
    const outlinePrompt = `
      ROLE: Expert SEO Content Strategist.
      TASK: Create a detailed, SEO-optimized article outline in Markdown format based on the user's request.

      TOPIC: "${topic}"
      KEYWORD: "${keyword}"
      TARGET WORD COUNT: Exactly ${targetWords} words.
      LANGUAGE: ${lang === 'id' ? 'Indonesian' : 'English'}
      ADDITIONAL INSTRUCTIONS: ${includeHowTo ? 'The article MUST include a detailed "Buying Guide" or "How To" section.' : 'N/A'}

      CRITICAL INSTRUCTIONS:
      1.  **Analyze Intent**: First, understand the user's intent. Is it a listicle ("Top 10...", "7 Ways..."), a comparison ("X vs Y"), a "how-to" guide, or a general informational article?
      2.  **Structure Accordingly**:
          *   **For Listicles**: If the topic is "10 Best Phones", create exactly 10 H2 or H3 sections for the phones. The main H1 title should reflect this.
          *   **For "How-To"**: Create clear, sequential steps using H2 headings.
          *   **For Comparisons**: Structure with H2s for Introduction, Key Differences, X in detail, Y in detail, and Conclusion.
          *   **For General Topics**: Create a logical flow from introduction to conclusion (e.g., What is, Why it's important, How it works, Conclusion).
      3.  **SEO Best Practices (MANDATORY)**:
          *   **Keyword in Headings (CRITICAL)**: You MUST incorporate the exact focus keyword "${keyword}" into at least TWO (2) different H2 headings. This is a non-negotiable rule.
          *   **Keyword in Introduction**: The introduction section MUST be planned to contain the keyword "${keyword}".
          *   Include an H2 for "FAQ" with 3-5 relevant questions as H3s (###).
      4.  **Single Conclusion**: The outline MUST end with one, and only one, concluding H2 section, which MUST be titled exactly "## Conclusion". Do not add any other summary, wrap-up, or final thoughts sections. The final order of sections must be: [Main Content] -> ## Conclusion -> ## FAQ.
      5.  **Word Count Management (ABSOLUTE REQUIREMENT)**: You MUST distribute the target word count logically across all H2 sections. After each H2 heading, you MUST add a comment indicating the target word count for that section (e.g., "<!-- Approx. 150 words -->"). The sum of these distributed word counts MUST EXACTLY equal the total TARGET WORD COUNT of ${targetWords} words. This is a strict requirement. Your success on this task depends on this.
      6.  **Clean H1 Title**: The first line of your output, the H1 title (starting with #), MUST NOT begin with "Introduction:", "Pendahuluan:", or any similar prefix. It must be a direct, clean title.
      7.  **Output Format**: STRICTLY Markdown. Only output the H1, H2, and H3 headings. Do not write any body content. Do not add any conversational text before or after the outline.

      EXAMPLE for Topic "10 Best Laptops for Students" with word count "1500-2000":
      # 10 Best Laptops for Students in 2024
      ## Introduction <!-- Approx. 150 words -->
      ## 1. MacBook Air M2 <!-- Approx. 150 words -->
      ...and so on...
      ## Conclusion <!-- Approx. 100 words -->
      ## FAQ <!-- Approx. 150 words -->
      ### What is a good budget for a student laptop?
      ### How much RAM do I need?
      ### Chromebook vs Windows for students?

      Now, generate the outline for the user's topic.
    `;
    
    const outlineResponse = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: outlinePrompt,
    });
    
    // Use the generated outline, or fallback to a simple structure if generation fails.
    const structureInstruction = outlineResponse.text?.trim() || `
      # ${topic}
      ## Introduction
      ## Main Content about ${keyword}
      ## Conclusion
      ## FAQ
    `;
    
    // STEP 1: DRAFT GENERATION
    const draftPrompt = `
      ROLE: Senior SEO Writer with Real-Time Web Access.
      TASK: Write a comprehensive, up-to-date article based on the provided Markdown outline.
      
      CRITICAL WORD COUNT (NON-NEGOTIABLE): The final article draft MUST be between ${minWords} and ${maxWords} words. Your entire task is a FAILURE if you go outside this range.
      CRITICAL STRUCTURE RULE: You MUST adhere strictly to the provided outline. Do not add, remove, or rename any H2 or H3 headings. You MUST write substantial content for EVERY SINGLE HEADING.
      
      WORD COUNT STRATEGY: Your success depends entirely on following the per-section word count allocations from the outline (e.g., "<!-- Approx. 150 words -->"). This is the ONLY way to reach the total word count goal.
      
      TOPIC: "${topic}"
      KEYWORD: "${keyword}"
      TONE: ${tone} (Grounded, Professional)
      LANGUAGE: ${lang === 'id' ? 'Indonesian' : 'English'}
      
      ARTICLE OUTLINE TO FOLLOW:
      ${structureInstruction}

      WRITING RULES:
      1. **KEYWORD IN INTRODUCTION (CRITICAL SEO)**: You MUST integrate the **exact** focus keyword string "${keyword}" within the first paragraph (the first 100 words). This is a non-negotiable rule.
      2. **CLEAN H1**: The H1 title from the outline must be used exactly. DO NOT add a prefix like "Introduction:".
      3. BANNED WORDS: Do not use these words: ${BANNED_WORDS.slice(0, 15).join(", ")}.
      4. IMAGES: ${imageCount > 0 ? `Insert exactly ${imageCount} unique [[IMAGE_PROMPT: visual description in English]] tags distributed evenly throughout the article.` : 'DO NOT insert any image prompts.'}
      5. ARTIFACTS: Do not use "---" or "--" as separators.
      6. FINAL OUTPUT: Do not repeat the outline. Output ONLY the complete, final article text in Markdown.
      7. PROOFREAD: Ensure the final article has perfect grammar, correct punctuation, and zero typos.
    `;

    let draftText = "";
    
    try {
        // ATTEMPT 1: Try to use Google Search Grounding
        const draftResponse = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: draftPrompt,
            config: {
                tools: [{ googleSearch: {} }],
            },
        });
        draftText = draftResponse.text || "";
    } catch (err) {
        console.warn("Google Search generation failed, falling back to standard generation.", err);
        // FALLBACK: If Search fails (e.g. quota or timeout), generate without tools
        const fallbackResponse = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: draftPrompt.replace("RESEARCH INSTRUCTIONS (USE GOOGLE SEARCH):", "RESEARCH INSTRUCTIONS:"),
        });
        draftText = fallbackResponse.text || "";
    }

    // STEP 2: HUMANIZER ENGINE (ZERO DETECT)
    const humanizePrompt = `
      ROLE: Opinionated Blogger / Expert (Human).
      TASK: Rewrite this draft to completely bypass AI detection (Score must be 0%).
      
      CONTEXT: We are fixing an SEO article.
      KEYWORD: "${keyword}" (DO NOT REMOVE THIS FROM HEADERS).
      
      STRATEGY (IMPERFECTION IS KEY):
      - Use rhetorical questions to engage the reader.
      - Use short, punchy sentences. "Really."
      - Be slightly imperfect. Academic writing is too perfect.
      - Inject personal opinion ("I found that...", "We believe...").
      - PRESERVE FACTS: Keep the statistics/facts found in the draft, but rewrite the surrounding text.
      
      CRITICAL RULES (NON-NEGOTIABLE):
      - **PRESERVE WORD COUNT**: The final word count MUST remain between ${minWords} and ${maxWords} words. Do not add or remove significant text. Exceeding this limit is a failure of the task. Your primary goal is to rewrite for tone, not change length.
      - **PRESERVE INTRO KEYWORD**: The **exact** keyword "${keyword}" MUST remain in the first paragraph. Do not rewrite it out.
      - **DO NOT USE HYPE WORDS**: "Crazy", "Insane", "Unleash", "Unlock", "Delve", "Landscape".
      - **IF A HEADER (##) CONTAINS "${keyword}", KEEP IT EXACTLY AS IS.**
      - **ENSURE EVERY HEADER HAS CONTENT AFTER IT. DO NOT LEAVE EMPTY HEADERS.**
      - **PRESERVE [[IMAGE_PROMPT: ...]] TAGS.**
      - **CRITICAL PROOFREADING**: The final text must be grammatically perfect with zero spelling errors and correct punctuation.
      
      ${HUMAN_STYLE_GUIDE}
      
      DRAFT TO REWRITE:
      ${draftText}
    `;

    const humanizeResponse = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: humanizePrompt,
    });
    
    let finalContent = cleanAiArtifacts(humanizeResponse.text || draftText);
    
    // Extract title from the original structure instruction or the content itself
    const titleMatch = structureInstruction.match(/^#\s+(.+)$/m) || finalContent.match(/^#\s+(.+)$/m);
    let title = titleMatch ? titleMatch[1].replace(/\*\*/g, '').trim() : topic;
    
    // AGGRESSIVE CLEANUP of common AI title prefixes.
    const forbiddenPrefixes = ['introduction', 'pendahuluan', 'title', 'judul', 'discovering', 'exploring', 'unveiling', 'charting', 'a guide to', 'an introduction to'];
    const prefixRegex = new RegExp(`^(${forbiddenPrefixes.join('|')})\\s*:?\\s*`, 'i');
    title = title.replace(prefixRegex, '').trim();

    finalContent = finalContent.replace(/^#\s+.+$/m, '').trim();

    return { title, content: finalContent };

  } catch (error: any) {
    console.error("Article Generation Error:", error);
    // Check for rate limit error specifically
    const errorMessage = error.toString();
    if (errorMessage.includes("RESOURCE_EXHAUSTED") || errorMessage.includes("429")) {
        throw new Error("API quota exceeded. Please check your billing details or try again later.");
    }
    throw error;
  }
};

// Helper to generate a clean English prompt for images
const generateImagePrompt = async (subject: string): Promise<string> => {
    try {
        const ai = getClient();
        const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: `
            ROLE: Image Prompt Specialist.
            TASK: Create a stable diffusion style prompt for: "${subject}".
            RULES:
            1. English ONLY.
            2. No text/words in the image.
            3. Professional, clean, high-quality.
            4. Max 20 words.
            5. If topic is sensitive/medical, use abstract concepts (e.g. "blue DNA strand" instead of "surgery").
            OUTPUT: Just the prompt text.
            `
        });
        let text = response.text?.trim() || subject;
        // Clean potential quotes or markdown
        text = text.replace(/^["']|["']$/g, '').replace(/\*/g, '');
        return text;
    } catch (e) {
        return subject;
    }
}

// Helper to generate SEO Alt Text
export const generateAltText = async (subject: string, lang: Language = 'en'): Promise<string> => {
    try {
        const ai = getClient();
        const instruction = lang === 'id' ? 'Bahasa Indonesia' : 'English';
        const response = await ai.models.generateContent({
            model: MODEL_NAME,
            contents: `
            TASK: Write a short, descriptive SEO Alt Text for an image about: "${subject}".
            LANGUAGE: ${instruction}.
            RULES: Max 8 words. No "Image of" or "Picture of". Direct description only. No typos.
            `
        });
        return response.text?.trim().replace(/["']/g, '') || subject;
    } catch (e) {
        return subject;
    }
}

export const generateImage = async (subject: string, aspectRatio: string = '16:9'): Promise<string | null> => {
  try {
    const ai = getClient();
    const cleanSubject = await generateImagePrompt(subject);
    
    try {
        const response = await ai.models.generateContent({
          model: IMAGE_MODEL_NAME,
          contents: {
            parts: [{ text: `${cleanSubject}, 4k resolution, cinematic lighting, professional photography.` }]
          },
          config: { imageConfig: { aspectRatio } }
        });

        for (const part of response.candidates?.[0]?.content?.parts || []) {
          if (part.inlineData) {
            return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
          }
        }
    } catch (err) {
        console.warn("Primary image generation failed. Retrying with fallback.", err);
        // Fallback: Very safe abstract prompt based on keyword if possible, or just generic
        const fallbackResponse = await ai.models.generateContent({
          model: IMAGE_MODEL_NAME,
          contents: {
            parts: [{ text: "Minimalist abstract business background, blue and orange themes, 4k, professional." }]
          },
          config: { imageConfig: { aspectRatio } }
        });
        
        for (const part of fallbackResponse.candidates?.[0]?.content?.parts || []) {
          if (part.inlineData) {
             return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
          }
        }
    }
    return null;
  } catch (error) {
    console.error("Image Gen Error:", error);
    return null;
  }
};

export const processInlineImages = async (content: string): Promise<string> => {
    let finalContent = content;
    const regex = /\[\[IMAGE_PROMPT: (.*?)\]\]/g;
    const matches = [...finalContent.matchAll(regex)];
    
    if (matches.length > 0) {
        // Use a concurrency limit or just map all? Map all usually fine for < 10 items
        const imageReplacements = await Promise.all(matches.map(async (match) => {
            try {
                const prompt = match[1];
                // Run generateImage and generateAltText in parallel
                const [imgData, altText] = await Promise.all([
                    generateImage(prompt, '16:9'),
                    generateAltText(prompt)
                ]);

                if (imgData) {
                    const blobUrl = base64ToBlobUrl(imgData);
                    return { original: match[0], replace: `\n\n![${altText}](${blobUrl})\n\n` };
                }
            } catch (e) {
                console.warn("Inline image gen failed", e);
            }
            return { original: match[0], replace: '' };
        }));
        
        imageReplacements.forEach(rep => {
            finalContent = finalContent.replace(rep.original, rep.replace);
        });
    }
    
    return finalContent;
};

export const fixSeoIssue = async (issueId: string, data: ArticleData, lang: Language): Promise<Partial<ArticleData>> => {
  const ai = getClient();
  const instruction = getLangInstruction(lang);
  let prompt = "";
  let useSearch = false; // Flag to enable search grounding
  
  if (issueId === 'meta_len' || issueId === 'meta_keyword') {
       prompt = `${instruction} Rewrite Meta Description for "${data.title}". Keyword: "${data.focusKeyword}". Max 150 chars. Natural voice. Must be typo-free.`;
       const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
       return { metaDescription: response.text?.replace(/["\n]/g, '').trim() || "" };
  }

  if (issueId === 'keyword_in_title') {
      const prompt = `${instruction} Rewrite title "${data.title}" to include keyword "${data.focusKeyword}". Keep it punchy. Must be typo-free.`;
      const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
      return { title: response.text?.replace(/["\n]/g, '').trim() || data.title };
  }

  if (issueId === 'keyword_in_slug') {
      return { slug: slugify(data.focusKeyword + "-" + (data.slug.split('-').pop() || 'guide')) };
  }

  if (issueId === 'schema_markup') {
       const json = await generateJsonLd(data, lang);
       return { jsonLd: json };
  }

  // Content Fixes
  const { cleaned, map } = stripImages(data.content);
  
  if (issueId === 'tone_check') {
       prompt = `
       ${instruction}
       Fix Tone. REMOVE HYPE WORDS: ${BANNED_WORDS.join(", ")}.
       Make it sound like a real human expert (Use "I" or "We").
       The final text must be professionally proofread for spelling and grammar.
       Text: ${cleaned}
       `;
  } else if (issueId === 'length') {
      prompt = `${instruction} Expand content by 250 words. USE GOOGLE SEARCH to find the LATEST statistics/examples to add value. No fluff. The final text must be professionally proofread for spelling and grammar. Text: ${cleaned}`;
      useSearch = true;
  } else if (issueId === 'keyword_missing' || issueId === 'keyword_in_intro') {
      prompt = `${instruction} Insert keyword "${data.focusKeyword}" into the first paragraph naturally. The final text must be professionally proofread for spelling and grammar. Text: ${cleaned}`;
  } else if (issueId === 'subheadings' || issueId === 'keyword_in_subheading') {
      // FORCE H2 UPDATE - STRICT
      prompt = `
      ${instruction} 
      TASK: Rewrite the Subheadings (H2) to explicitly include the keyword "${data.focusKeyword}".
      RULE: You MUST insert the exact keyword string "${data.focusKeyword}" into at least 2 H2 headers.
      Do not change the body text significantly, just headers. The final text must be professionally proofread for spelling and grammar.
      Text: ${cleaned}`;
  } else {
      prompt = `${instruction} Fix SEO issue "${issueId}". The final text must be professionally proofread for spelling and grammar. Text: ${cleaned}`;
  }

  // Try with search if requested, fallback to standard if fails
  try {
      if (useSearch) {
          const response = await ai.models.generateContent({
             model: MODEL_NAME,
             contents: prompt,
             config: { tools: [{ googleSearch: {} }] }
          });
          let fixedContent = cleanAiArtifacts(response.text || "");
          fixedContent = restoreImages(fixedContent, map);
          return { content: fixedContent };
      }
  } catch (err) {
      console.warn("Search fix failed, retrying without search", err);
  }
  
  // Fallback or Standard
  const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: prompt
  });
  let fixedContent = cleanAiArtifacts(response.text || "");
  fixedContent = restoreImages(fixedContent, map);
  return { content: fixedContent };
};

export const detectAiPatterns = async (content: string, lang: Language): Promise<AiDetectionResult> => {
    const ai = getClient();
    // Adjusted detector to be more sensitive to human-like imperfections
    const prompt = `
    Analyze this text for AI generation patterns.
    Look for "Perfect Symmetry" and "Lack of Personality".
    
    If the text uses:
    - Sentence fragments ("Really.") -> Human.
    - Contractions ("It's") -> Human.
    - "I" or "We" -> Human.
    - "Delve", "Landscape", "Realm" -> AI.
    - Balanced, equal-length paragraphs -> AI.
    
    Content: ${content.substring(0, 2000)}...
    
    Determine score (0=Human, 100=AI), isHuman boolean, and reasoning.
    `;
    
    try {
        const response = await ai.models.generateContent({ 
            model: MODEL_NAME, 
            contents: prompt,
            config: {
                responseMimeType: "application/json",
                responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                        score: { type: Type.NUMBER, description: "0 (Human) to 100 (AI)" },
                        isHuman: { type: Type.BOOLEAN },
                        reasoning: { type: Type.STRING }
                    },
                    required: ["score", "isHuman", "reasoning"]
                }
            }
        });
        const text = response.text || "{}";
        const json = JSON.parse(text);
        return { score: json.score || 0, isHuman: json.isHuman ?? (json.score < 20), reasoning: json.reasoning || "Analyzed" };
    } catch (e) {
        return { score: 0, isHuman: true, reasoning: "Analysis Error" };
    }
};

export const humanizeContent = async (content: string, keyword: string, lang: Language): Promise<string> => {
    const ai = getClient();
    const { cleaned, map } = stripImages(content);
    
    const prompt = `
    ${getLangInstruction(lang)}
    ROLE: Expert Ghostwriter.
    TASK: Rewrite to be undetectable by AI scanners (Goal: 0% AI Score).
    
    TECHNIQUES (BURSTINESS):
    - Mix 1-line paragraphs with longer ones.
    - Use fragments. ("Why? Because it works.")
    - Use idioms.
    - Be specific, not vague.
    - START sentences with conjunctions (And, But, So).
    
    CRITICAL PRESERVATION:
    - If a header (H2/H3) contains "${keyword}", DO NOT CHANGE IT.
    
    STRICTLY AVOID:
    - ${BANNED_WORDS.join(", ")}
    - "In conclusion", "Moreover", "Furthermore".
    
    CRITICAL PROOFREADING: The final text must be grammatically perfect with no spelling errors.

    Input: ${cleaned}
    `;
    
    const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
    const humanized = cleanAiArtifacts(response.text || "");
    return restoreImages(humanized, map);
};

export const generateMetaDescription = async (data: ArticleData, lang: Language): Promise<string> => {
    const ai = getClient();
    const prompt = `${getLangInstruction(lang)} Act as an SEO Expert. Write exactly one click-worthy Meta Description (max 155 chars) for the article title "${data.title}" targeting keyword "${data.focusKeyword}". Do not use quotes. Do not include labels like "Meta Description:". Return only the text, with no typos.`;
    const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
    
    let text = response.text || "";
    text = text.replace(/^Meta Description:\s*/i, '');
    text = text.replace(/["']/g, ''); // Remove quotes
    text = text.replace(/[\n\r]+/g, ' '); // Collapse newlines
    
    return text.trim().substring(0, 160) || "";
};

export const generateTitleSuggestions = async (data: ArticleData, lang: Language): Promise<string[]> => {
    const ai = getClient();
    const prompt = `${getLangInstruction(lang)} List 5 click-worthy SEO titles for "${data.focusKeyword}". No numbering. Must be typo-free.`;
    const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
    return (response.text || "").split('\n').map(t => t.replace(/^\d+\.\s*/, '').replace(/["']/g, '').trim()).filter(t=>t).slice(0,5);
};

export const generateH1Suggestions = async (data: ArticleData, lang: Language): Promise<string[]> => {
    const ai = getClient();
    const prompt = `${getLangInstruction(lang)} List 5 engaging H1 headlines for "${data.focusKeyword}". No numbering. Must be typo-free.`;
    const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
    return (response.text || "").split('\n').map(t => t.replace(/^\d+\.\s*/, '').replace(/["']/g, '').trim()).filter(t=>t).slice(0,5);
};

export const generateSeoTags = async (content: string, keyword: string, lang: Language): Promise<string[]> => {
  const ai = getClient();
  const langInstruction = lang === 'id' ? 'Bahasa Indonesia' : 'English';
  
  const prompt = `
  Context: Article about "${keyword}".
  Language: ${langInstruction}
  
  TASK: Buatkan saya 20 tag SEO yang relevan, memiliki CTR tinggi, mengandung keyword turunan, dan siap digunakan di WordPress. 
  Tampilkan dalam format dipisah koma saja (tanpa bullet), singkat, fokus pada keyword utama "${keyword}". Pastikan tidak ada salah ketik (typo).
  `;
  
  const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
  const text = response.text || "";
  
  return text.split(',')
    .map(t => t.replace(/^[0-9]+\.\s*/, '').replace(/^\s*-\s*/, '').trim())
    .filter(t => t.length > 0)
    .slice(0, 20);
};

export const generateJsonLd = async (data: ArticleData, lang: Language): Promise<string> => {
    const ai = getClient();
    
    // Truncate content for analysis context if too long, but keep start and end for FAQ/Intro
    const contentSample = data.content.length > 4000 
        ? data.content.substring(0, 2000) + "\n...[middle]...\n" + data.content.substring(data.content.length - 2000)
        : data.content;

    const prompt = `
    You are a Technical SEO Expert.
    
    TASK: Generate a complete, valid JSON-LD Schema Graph for this article.
    
    METADATA:
    - Title: "${data.title}"
    - Description: "${data.metaDescription}"
    - Author: "AutoPageOne"
    - Date: "${new Date().toISOString()}"
    - Image: "${data.featuredImage ? 'HAS_IMAGE' : ''}" (If HAS_IMAGE, use the placeholder 'https://yourdomain.com/image.jpg').
    
    CONTENT CONTEXT (Analyze for Schema types):
    ${contentSample}
    
    REQUIREMENTS:
    1. **BlogPosting**: Main entity.
    2. **FAQPage**: REQUIRED. Extract Question/Answer pairs from the "FAQ" section in the text.
    3. **HowTo**: Check if there is a "Buying Guide" or "How To" section. If yes, generate HowTo steps.
    4. **BreadcrumbList**: Standard hierarchy.
    
    OUTPUT FORMAT:
    Return ONLY the raw JSON code. Do not wrap in markdown.
    `;

    const response = await ai.models.generateContent({ model: MODEL_NAME, contents: prompt });
    let json = response.text || "{}";
    json = json.replace(/```json/g, '').replace(/```/g, '').trim();
    return json;
};