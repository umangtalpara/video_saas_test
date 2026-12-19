import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { VideoProjectDocument } from './schemas/project.schema';
import { SceneStatus } from './schemas/scene.schema';

export interface PlannedScene {
  sceneNumber: number;
  narration: string;
  visualPrompt: string;
  negativePrompt: string;
  plannedDurationSeconds: number;
  providerId: string;
  modelId: string;
  generationMode: string;
  continuityNotes: string;
  transition: string;
  status: SceneStatus;
}

const NARRATION_TEMPLATES = [
  'In the beginning, {subject} unfolds with quiet intensity as light breaks across the scene.',
  'As the journey continues, {subject} gains momentum, revealing unexpected layers of detail.',
  'At the peak moment, {subject} transforms dramatically with cinematic visual flair.',
  'The perspective widens, emphasizing the scale and atmosphere of {subject}.',
  'Dynamic motion sweeps across {subject}, capturing every reflection and nuance.',
  'Finally, the scene gently resolves, leaving a lingering impression of {subject}.',
];

const VISUAL_ANGLES = [
  'Cinematic wide establishing shot, atmospheric volumetric lighting, slow smooth tracking camera, 8k resolution, photorealistic',
  'Dynamic medium tracking shot with subtle shallow depth of field, natural motion blur, hyper-detailed textures',
  'Close-up dramatic focus on intricate details, glowing reflections, cinematic anamorphic lens bokeh',
  'Low-angle sweeping panoramic shot moving forward, immersive dramatic lighting, high production value',
  'Overhead aerial drone shot descending gently, smooth gimbal movement, cinematic color grading',
  'Cinematic resolution hero shot, camera pulling back gradually, epic golden hour lighting',
];

interface RawLlmScene {
  narration?: unknown;
  visualPrompt?: unknown;
  negativePrompt?: unknown;
  plannedDurationSeconds?: unknown;
  continuityNotes?: unknown;
  transition?: unknown;
}

@Injectable()
export class ScriptPlannerService {
  private readonly logger = new Logger(ScriptPlannerService.name);

  public async planScenesWithLlm(
    project: VideoProjectDocument,
    additionalInstructions?: string,
  ): Promise<PlannedScene[]> {
    const apiKey = process.env['LLM_API_KEY'] || process.env['OPENAI_API_KEY'];
    const baseUrl = (process.env['LLM_API_BASE_URL'] || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = process.env['LLM_MODEL'] || 'gpt-4o-mini';

    if (!apiKey || process.env['NODE_ENV'] === 'test') {
      if (!apiKey && process.env['NODE_ENV'] !== 'test') {
        this.logger.warn(
          'LLM_API_KEY / OPENAI_API_KEY not configured — using deterministic template planner',
        );
      }
      return this.planScenes(project, additionalInstructions);
    }

    const targetDuration = project.targetDurationSeconds || 30;
    const clipDuration = 5;
    const sceneCount = Math.max(1, Math.round(targetDuration / clipDuration));
    const systemPrompt =
      'You are an expert video director and scriptwriter. Return ONLY a JSON object with a "scenes" array. Each scene must have: narration (string), visualPrompt (string), negativePrompt (string), plannedDurationSeconds (integer 3-10), continuityNotes (string), transition ("none"|"fade"|"dissolve"|"cut").';
    const userPrompt = [
      `Video prompt: ${project.prompt}`,
      `Style: ${project.style || 'cinematic'}`,
      `Aspect ratio: ${project.aspectRatio || '9:16'}`,
      `Language: ${project.language || 'en'}`,
      `Target total duration: ${targetDuration}s across ${sceneCount} scenes (~${clipDuration}s each).`,
      additionalInstructions ? `Additional instructions: ${additionalInstructions}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const response = await axios.post<{
        choices?: Array<{ message?: { content?: string } }>;
      }>(
        `${baseUrl}/chat/completions`,
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.7,
          response_format: { type: 'json_object' },
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 45000,
        },
      );

      const content = response.data?.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('LLM returned empty message content');
      }

      const parsed = JSON.parse(content) as { scenes?: RawLlmScene[] };
      if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('LLM response did not contain a valid scenes array');
      }
      return parsed.scenes.map((raw, idx) =>
        this.normalizeScene(raw, idx + 1, project, clipDuration),
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown LLM error';
      this.logger.error(`LLM script planning failed (${msg}); falling back to template planner`);
      return this.planScenes(project, additionalInstructions);
    }
  }

  private normalizeScene(raw: RawLlmScene, sceneNumber: number, project: VideoProjectDocument, defaultDuration: number): PlannedScene {
    const durationNum = Number(raw.plannedDurationSeconds);
    const plannedDurationSeconds = Number.isFinite(durationNum) && durationNum >= 3 && durationNum <= 10 ? Math.round(durationNum) : defaultDuration;
    const validTransitions = new Set(['none', 'fade', 'dissolve', 'cut']);
    const rawTransition = String(raw.transition || (sceneNumber === 1 ? 'none' : 'dissolve'));
    return {
      sceneNumber,
      narration: String(raw.narration || '').trim() || `Scene ${sceneNumber}: ${project.prompt}`,
      visualPrompt: String(raw.visualPrompt || '').trim() || `${project.style || 'cinematic'} shot of ${project.prompt}`,
      negativePrompt: String(raw.negativePrompt || '').trim() || 'blurry, low quality, distorted, watermark, text artifacts',
      plannedDurationSeconds,
      providerId: project.providerId || 'runway',
      modelId: project.modelId || 'gen4_turbo',
      generationMode: 'text_to_video',
      continuityNotes: String(raw.continuityNotes || '').trim(),
      transition: validTransitions.has(rawTransition) ? rawTransition : 'dissolve',
      status: SceneStatus.DRAFT,
    };
  }

  private splitDurations(targetDuration: number): number[] {
    const total = Math.max(3, Math.round(targetDuration));
    if (total <= 10) return [total];
    const sceneCount = Math.max(1, Math.ceil(total / 5));
    const base = Math.floor(total / sceneCount);
    const remainder = total % sceneCount;
    return Array.from({ length: sceneCount }, (_, i) => base + (i < remainder ? 1 : 0));
  }

  public planScenes(
    project: VideoProjectDocument,
    additionalInstructions?: string,
  ): PlannedScene[] {
    const durations = this.splitDurations(project.targetDurationSeconds || 30);
    const sceneCount = durations.length;
    const promptText = project.prompt.trim();
    const style = project.style || 'cinematic';
    const aspect = project.aspectRatio || '9:16';
    const instructions = additionalInstructions ? ` (${additionalInstructions})` : '';

    return durations.map((plannedDurationSeconds, idx) => {
      const i = idx + 1;
      const narration = (NARRATION_TEMPLATES[idx % NARRATION_TEMPLATES.length] || '').replace('{subject}', promptText.slice(0, 80));
      const visualAngle = VISUAL_ANGLES[idx % VISUAL_ANGLES.length] || '';
      return {
        sceneNumber: i,
        narration,
        visualPrompt: `${visualAngle}. Subject: ${promptText}. Style: ${style}. Aspect: ${aspect}${instructions}.`,
        negativePrompt: 'blurry, low quality, distorted, extra limbs, watermark, text artifacts, bad anatomy',
        plannedDurationSeconds,
        providerId: project.providerId || 'runway',
        modelId: project.modelId || 'gen4_turbo',
        generationMode: 'text_to_video',
        continuityNotes: i === 1 ? 'Establish setting and lighting palette' : `Match camera direction and color tone with scene ${i - 1}`,
        transition: i === 1 ? 'none' : i === sceneCount ? 'fade' : 'dissolve',
        status: SceneStatus.DRAFT,
      };
    });
  }
}
