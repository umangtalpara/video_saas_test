'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  createProject,
  generateProjectScript,
  uploadReferenceImage,
  uploadAudioTrack,
  generateTtsNarration,
} from '../../../lib/api/projects';
import { fetchProviders, fetchProviderModels } from '../../../lib/api/providers';
import { fetchProviderConnections } from '../../../lib/api/provider-connections';
import { AspectRatio } from '../../../types/projects';
import { Provider, ProviderModel } from '../../../types/providers';
import { ProviderConnection } from '../../../types/provider-connections';
import { BillingBadge } from '../../../components/providers/billing-badge';

const STYLES = [
  {
    id: 'cinematic',
    label: 'Cinematic',
    desc: 'Dramatic lighting, anamorphic lens, 8k quality',
    bestFor: 'Movie-style trailers, storytelling, dramatic promos',
  },
  {
    id: 'realistic',
    label: 'Photorealistic',
    desc: 'Natural daylight, lifelike textures and skin tones',
    bestFor: 'Product demos, vlogs, lifelike scenes, ads',
  },
  {
    id: 'anime',
    label: 'Anime / Manga',
    desc: 'Vibrant hand-drawn aesthetic and dynamic motion',
    bestFor: '2D cartoon stories, anime shorts, character comedy',
  },
  {
    id: '3d_render',
    label: '3D CGI Render',
    desc: 'Octane render, Pixar-style animation and materials',
    bestFor: 'Pixar-style kids/cartoon videos, mascots, explainers',
  },
  {
    id: 'cyberpunk',
    label: 'Cyberpunk Neon',
    desc: 'Holograms, dark rainy streets and glowing neon signs',
    bestFor: 'Tech/gaming intros, sci-fi music videos, dark neon Reels',
  },
];

const DURATION_PRESETS = [5, 8, 15, 30, 60, 90, 120];
const MIN_DURATION_SEC = 3;
const MAX_DURATION_SEC = 300;

function estimateSceneCount(seconds: number): number {
  const safe = Math.max(MIN_DURATION_SEC, Math.round(seconds || 0));
  return safe <= 10 ? 1 : Math.ceil(safe / 5);
}

export default function VideoCreationWizardPage(): React.JSX.Element {
  const router = useRouter();

  const [step, setStep] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(false);
  const [initLoading, setInitLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Form State
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState('cinematic');
  const [targetDuration, setTargetDuration] = useState<number>(15);
  const [isCustomDuration, setIsCustomDuration] = useState<boolean>(false);
  const [customDurationInput, setCustomDurationInput] = useState<string>('15');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [resolution, setResolution] = useState<'360p' | '720p' | '1080p'>('720p');
  const [language, setLanguage] = useState('en');

  // I2V Reference Image
  const [generationMode, setGenerationMode] = useState<'text_to_video' | 'image_to_video'>('text_to_video');
  const [referenceImageFile, setReferenceImageFile] = useState<File | null>(null);
  const [referenceImagePreview, setReferenceImagePreview] = useState<string | null>(null);

  // Audio & Subtitles
  const [burnSubtitles, setBurnSubtitles] = useState<boolean>(false);
  const [audioMode, setAudioMode] = useState<'none' | 'upload' | 'tts'>('none');
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [ttsProvider, setTtsProvider] = useState<'openai' | 'elevenlabs' | 'google'>('openai');
  const [ttsVoice, setTtsVoice] = useState<string>('alloy');
  const [ttsApiKey, setTtsApiKey] = useState<string>('');

  // Cost / Billing Confirmation
  const [paidConfirmed, setPaidConfirmed] = useState<boolean>(false);

  // Providers & Connections
  const [providers, setProviders] = useState<Provider[]>([]);
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>('');
  const [availableModels, setAvailableModels] = useState<ProviderModel[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  const enabledConnections = connections.filter((c) => c.isEnabled);
  const connectedProviderIds = new Set(enabledConnections.map((c) => c.providerId));
  const integratedProviders = providers.filter((p) =>
    connectedProviderIds.has(p.providerId),
  );
  const providerConnections = enabledConnections.filter(
    (c) => c.providerId === selectedProviderId,
  );

  useEffect(() => {
    async function loadEngines() {
      try {
        setInitLoading(true);
        const [provList, connList] = await Promise.all([
          fetchProviders(),
          fetchProviderConnections(),
        ]);
        const activeConns = connList.filter((c) => c.isEnabled);
        const activeIds = new Set(activeConns.map((c) => c.providerId));
        const connectedOnly = provList.filter((p) => activeIds.has(p.providerId));

        setProviders(provList);
        setConnections(connList);

        if (connectedOnly.length > 0) {
          const firstProv = connectedOnly[0]!;
          setSelectedProviderId(firstProv.providerId);
          const firstConn = activeConns.find(
            (c) => c.providerId === firstProv.providerId,
          );
          setSelectedConnectionId(firstConn?.id || '');
          const models = await fetchProviderModels(firstProv.providerId);
          setAvailableModels(models);
          if (models.length > 0 && models[0]) {
            setSelectedModelId(models[0].modelId);
          }
        } else {
          setSelectedProviderId('');
          setSelectedConnectionId('');
          setAvailableModels([]);
          setSelectedModelId('');
        }
      } catch (err: unknown) {
        setError(
          err instanceof Error ? err.message : 'Failed to load video providers',
        );
      } finally {
        setInitLoading(false);
      }
    }

    void loadEngines();
  }, []);

  const handleProviderChange = async (providerId: string) => {
    setSelectedProviderId(providerId);
    const firstConn = enabledConnections.find((c) => c.providerId === providerId);
    setSelectedConnectionId(firstConn?.id || '');
    try {
      const models = await fetchProviderModels(providerId);
      setAvailableModels(models);
      if (models.length > 0 && models[0]) {
        setSelectedModelId(models[0].modelId);
      } else {
        setSelectedModelId('');
      }
    } catch {
      setAvailableModels([]);
      setSelectedModelId('');
    }
  };

  const selectedProvider = integratedProviders.find(
    (p) => p.providerId === selectedProviderId,
  );
  const selectedModel = availableModels.find((m) => m.modelId === selectedModelId);
  const selectedConnection = providerConnections.find(
    (c) => c.id === selectedConnectionId,
  );
  const isPaidOrUnknown =
    selectedProvider?.billingClassification === 'paid' ||
    selectedProvider?.billingClassification === 'unknown';

  const resolutionCostMultiplier = resolution === '360p' ? 0.35 : resolution === '1080p' ? 1.5 : 1;
  const clipMaxSec = selectedModel?.maxDurationSeconds || 5;
  const expectedScenes =
    targetDuration <= clipMaxSec
      ? 1
      : Math.max(1, Math.ceil(targetDuration / Math.min(clipMaxSec, 5)));
  const baseCostPerSec = selectedModel?.estimatedCostPerSecond ?? 0;
  const estimatedCostLow = baseCostPerSec * targetDuration * resolutionCostMultiplier * 0.85;
  const estimatedCostHigh = baseCostPerSec * targetDuration * resolutionCostMultiplier * 1.15;

  const handleReferenceImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Reference image must be JPEG, PNG, or WEBP.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Reference image must be smaller than 10 MB.');
      return;
    }
    setError(null);
    setReferenceImageFile(file);
    setGenerationMode('image_to_video');
    const reader = new FileReader();
    reader.onload = () => setReferenceImagePreview(typeof reader.result === 'string' ? reader.result : null);
    reader.readAsDataURL(file);
  };

  const handleAudioFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setError('Audio file must be smaller than 25 MB.');
      return;
    }
    setError(null);
    setAudioFile(file);
  };

  const handleCreateAndPlan = async () => {
    if (!prompt.trim()) {
      setError('Please provide a prompt for your video idea');
      setStep(1);
      return;
    }

    if (!selectedProviderId || !selectedConnectionId) {
      setError('Please connect and select a provider API key first');
      setStep(3);
      return;
    }

    if (isPaidOrUnknown && !paidConfirmed) {
      setError('Please confirm the billing notice for this paid/unknown provider before continuing.');
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const project = await createProject({
        title: title.trim() || undefined,
        prompt: prompt.trim(),
        targetDurationSeconds: targetDuration,
        aspectRatio,
        resolution,
        language,
        style,
        providerId: selectedProviderId,
        providerConnectionId: selectedConnectionId || undefined,
        modelId: selectedModelId,
        generationMode: referenceImageFile ? 'image_to_video' : generationMode,
        burnSubtitles,
        ttsEnabled: audioMode === 'tts',
        ttsProvider: audioMode === 'tts' ? ttsProvider : undefined,
        ttsVoice: audioMode === 'tts' ? ttsVoice : undefined,
      });

      if (referenceImageFile) {
        await uploadReferenceImage(project.id, referenceImageFile);
      }

      if (audioMode === 'upload' && audioFile) {
        await uploadAudioTrack(project.id, audioFile);
      }

      // Generate initial script plan
      await generateProjectScript(project.id);

      if (audioMode === 'tts' && ttsApiKey.trim()) {
        try {
          await generateTtsNarration(project.id, {
            provider: ttsProvider,
            apiKey: ttsApiKey.trim(),
            voice: ttsVoice.trim() || undefined,
          });
        } catch {
          // Script succeeded; user can retry TTS from edit-script page
        }
      }

      // Navigate to Script Review screen
      router.push(`/videos/${project.id}/edit-script`);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to generate video script plan',
      );
      setLoading(false);
    }
  };

  if (initLoading) {
    return (
      <div className="container mx-auto max-w-3xl px-4 py-16 text-center text-sm text-neutral-500">
        Loading video creation wizard...
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-3xl px-4 py-8">
      {/* Stepper Header */}
      <div className="mb-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
              Create New AI Video
            </h1>
            <p className="mt-1 text-xs text-neutral-500">
              Step {step} of 4: {step === 1 ? 'Concept & Style' : step === 2 ? 'Format & Length' : step === 3 ? 'AI Engine & Key' : 'Review & Generate Script'}
            </p>
          </div>
          <Link
            href="/dashboard"
            className="inline-flex w-fit items-center rounded-lg border border-neutral-300 px-3.5 py-2 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
          >
            ← Back to Dashboard
          </Link>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          {[1, 2, 3, 4].map((s) => (
            <div
              key={s}
              className={`h-1.5 flex-1 rounded-full transition-all ${
                s <= step ? 'bg-primary' : 'bg-neutral-200 dark:bg-neutral-800'
              }`}
            />
          ))}
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Step 1: Prompt & Style */}
      {step === 1 && (
        <div className="space-y-6">
          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Project Title (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Deep Ocean Mysteries"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Video Concept / Idea Prompt *
            </label>
            <textarea
              rows={4}
              placeholder="Describe your story or video in detail... e.g. A serene aerial drone flight through misty redwood forests at dawn, tracking a herd of wild elk through golden light rays."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white p-3 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Visual Style
            </label>
            <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStyle(st.id)}
                  className={`flex flex-col text-left rounded-xl border p-3 transition ${
                    style === st.id
                      ? 'border-primary bg-primary/5 shadow-sm dark:bg-primary/10'
                      : 'border-neutral-200 hover:border-neutral-300 dark:border-neutral-800 dark:hover:border-neutral-700'
                  }`}
                >
                  <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                    {st.label}
                  </span>
                  <span className="mt-0.5 text-[11px] text-neutral-500">
                    {st.desc}
                  </span>
                  <span className="mt-1.5 text-[10px] font-medium text-primary/80 dark:text-primary/90">
                    Best for: {st.bestFor}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Optional Image-to-Video Reference Image */}
          <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-4 dark:border-neutral-800 dark:bg-neutral-900/50">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  Reference Image (Optional — Image-to-Video)
                </p>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  Upload a first-frame or character reference (JPEG, PNG, WEBP, max 10 MB) to improve scene continuity.
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-neutral-200 bg-white p-0.5 text-[11px] dark:border-neutral-700 dark:bg-neutral-950">
                <button
                  type="button"
                  onClick={() => {
                    setGenerationMode('text_to_video');
                    setReferenceImageFile(null);
                    setReferenceImagePreview(null);
                  }}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    generationMode === 'text_to_video'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  Text-to-Video
                </button>
                <button
                  type="button"
                  onClick={() => setGenerationMode('image_to_video')}
                  className={`rounded-md px-2.5 py-1 font-medium transition ${
                    generationMode === 'image_to_video'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  Image-to-Video
                </button>
              </div>
            </div>

            {generationMode === 'image_to_video' && (
              <div className="mt-3 flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-neutral-300 bg-white px-4 py-2.5 text-xs font-medium text-neutral-700 transition hover:border-primary dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
                  <span>{referenceImageFile ? `Selected: ${referenceImageFile.name}` : 'Choose Reference Image'}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleReferenceImageChange}
                    className="hidden"
                  />
                </label>
                {referenceImagePreview && (
                  <div className="relative flex items-center gap-2">
                    <img
                      src={referenceImagePreview}
                      alt="Reference preview"
                      className="h-14 w-14 rounded-lg border border-neutral-200 object-cover dark:border-neutral-700"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setReferenceImageFile(null);
                        setReferenceImagePreview(null);
                      }}
                      className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Step 2: Format & Duration */}
      {step === 2 && (
        <div className="space-y-6">
          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Target Duration
            </label>
            <div className="mt-2 grid grid-cols-4 gap-3 sm:grid-cols-4">
              {DURATION_PRESETS.map((dur) => {
                const count = estimateSceneCount(dur);
                const active = !isCustomDuration && targetDuration === dur;
                return (
                  <button
                    key={dur}
                    type="button"
                    onClick={() => {
                      setIsCustomDuration(false);
                      setTargetDuration(dur);
                      setCustomDurationInput(String(dur));
                      setError(null);
                    }}
                    className={`rounded-xl border py-3 text-center transition ${
                      active
                        ? 'border-primary bg-primary/5 font-semibold text-primary dark:bg-primary/10'
                        : 'border-neutral-200 text-neutral-700 hover:border-neutral-300 dark:border-neutral-800 dark:text-neutral-300'
                    }`}
                  >
                    <span className="text-base">{dur}s</span>
                    <span className="block text-[10px] text-neutral-500">
                      {count} {count === 1 ? 'scene' : 'scenes'}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setIsCustomDuration(true);
                  setCustomDurationInput(String(targetDuration));
                  setError(null);
                }}
                className={`rounded-xl border py-3 text-center transition ${
                  isCustomDuration
                    ? 'border-primary bg-primary/5 font-semibold text-primary dark:bg-primary/10'
                    : 'border-neutral-200 text-neutral-700 hover:border-neutral-300 dark:border-neutral-800 dark:text-neutral-300'
                }`}
              >
                <span className="text-base">Custom</span>
                <span className="block text-[10px] text-neutral-500">
                  {MIN_DURATION_SEC}s–{MAX_DURATION_SEC}s
                </span>
              </button>
            </div>

            {isCustomDuration && (
              <div className="mt-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900/60">
                <label
                  htmlFor="customDurationSeconds"
                  className="block text-[11px] font-medium text-neutral-700 dark:text-neutral-300"
                >
                  Custom Duration (seconds, {MIN_DURATION_SEC}–{MAX_DURATION_SEC})
                </label>
                <div className="mt-1.5 flex items-center gap-3">
                  <input
                    id="customDurationSeconds"
                    type="number"
                    min={MIN_DURATION_SEC}
                    max={MAX_DURATION_SEC}
                    step={1}
                    value={customDurationInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomDurationInput(val);
                      const parsed = parseInt(val, 10);
                      if (Number.isFinite(parsed)) {
                        setTargetDuration(parsed);
                      }
                    }}
                    className="w-32 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  />
                  <span className="text-xs text-neutral-500">
                    ≈ {estimateSceneCount(targetDuration)}{' '}
                    {estimateSceneCount(targetDuration) === 1 ? 'scene' : 'scenes'}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Aspect Ratio
            </label>
            <div className="mt-2 grid grid-cols-3 gap-3">
              {[
                { ratio: '9:16' as AspectRatio, label: '9:16 Portrait', desc: 'Reels, Shorts, TikTok' },
                { ratio: '16:9' as AspectRatio, label: '16:9 Landscape', desc: 'YouTube, Web, Desktop' },
                { ratio: '1:1' as AspectRatio, label: '1:1 Square', desc: 'Instagram, Feeds' },
              ].map((item) => (
                <button
                  key={item.ratio}
                  type="button"
                  onClick={() => setAspectRatio(item.ratio)}
                  className={`rounded-xl border p-3 text-left transition ${
                    aspectRatio === item.ratio
                      ? 'border-primary bg-primary/5 font-semibold text-primary dark:bg-primary/10'
                      : 'border-neutral-200 text-neutral-700 hover:border-neutral-300 dark:border-neutral-800 dark:text-neutral-300'
                  }`}
                >
                  <span className="text-xs font-semibold">{item.label}</span>
                  <span className="block text-[10px] text-neutral-500">{item.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Resolution (Affects API Cost)
            </label>
            <div className="mt-2 grid grid-cols-3 gap-3">
              {[
                { id: '360p' as const, label: '360p Draft', desc: 'Lowest cost (~65% cheaper)' },
                { id: '720p' as const, label: '720p HD', desc: 'Standard quality & cost' },
                { id: '1080p' as const, label: '1080p Full HD', desc: 'Upscaled (~50% higher cost)' },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setResolution(item.id)}
                  className={`rounded-xl border p-3 text-left transition ${
                    resolution === item.id
                      ? 'border-primary bg-primary/5 font-semibold text-primary dark:bg-primary/10'
                      : 'border-neutral-200 text-neutral-700 hover:border-neutral-300 dark:border-neutral-800 dark:text-neutral-300'
                  }`}
                >
                  <span className="text-xs font-semibold">{item.label}</span>
                  <span className="block text-[10px] text-neutral-500">{item.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Narration Language
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            >
              <option value="en">English</option>
              <option value="es">Spanish</option>
              <option value="hi">Hindi</option>
              <option value="gu">Gujarati</option>
              <option value="fr">French</option>
              <option value="de">German</option>
            </select>
          </div>

          {/* Audio & Subtitles */}
          <div className="space-y-4 rounded-xl border border-neutral-200 bg-neutral-50/70 p-4 dark:border-neutral-800 dark:bg-neutral-900/50">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  Audio, Voiceover & Subtitles (Optional)
                </p>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  Upload licensed background music/narration or generate BYOK TTS narration synced to your script.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-neutral-700 dark:text-neutral-300">
                <input
                  type="checkbox"
                  checked={burnSubtitles}
                  onChange={(e) => setBurnSubtitles(e.target.checked)}
                  className="h-4 w-4 rounded border-neutral-300 text-primary focus:ring-primary"
                />
                Burn Subtitles
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'none' as const, label: 'No Extra Audio' },
                { id: 'upload' as const, label: 'Upload Music / Audio' },
                { id: 'tts' as const, label: 'BYOK TTS Voiceover' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAudioMode(opt.id)}
                  className={`rounded-lg border px-3 py-2 text-xs font-medium transition ${
                    audioMode === opt.id
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-neutral-200 bg-white text-neutral-700 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {audioMode === 'upload' && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-700 hover:border-primary dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
                  <span>{audioFile ? `Selected: ${audioFile.name}` : 'Choose MP3 / WAV / M4A (max 25 MB)'}</span>
                  <input
                    type="file"
                    accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/mp4,audio/m4a,audio/ogg"
                    onChange={handleAudioFileChange}
                    className="hidden"
                  />
                </label>
                {audioFile && (
                  <button
                    type="button"
                    onClick={() => setAudioFile(null)}
                    className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}

            {audioMode === 'tts' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    TTS Provider
                  </label>
                  <select
                    value={ttsProvider}
                    onChange={(e) => {
                      const next = e.target.value as 'openai' | 'elevenlabs' | 'google';
                      setTtsProvider(next);
                      setTtsVoice(
                        next === 'elevenlabs'
                          ? '21m00Tcm4TlvDq8ikWAM'
                          : next === 'google'
                            ? 'en-US-Standard-C'
                            : 'alloy',
                      );
                    }}
                    className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  >
                    <option value="openai">OpenAI TTS</option>
                    <option value="elevenlabs">ElevenLabs</option>
                    <option value="google">Google Cloud TTS</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    Voice Name / ID
                  </label>
                  <input
                    type="text"
                    value={ttsVoice}
                    onChange={(e) => setTtsVoice(e.target.value)}
                    placeholder="alloy"
                    className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                    BYOK TTS API Key (not saved)
                  </label>
                  <input
                    type="password"
                    value={ttsApiKey}
                    onChange={(e) => setTtsApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Step 3: Engine & Provider Key */}
      {step === 3 && (
        <div className="space-y-6">
          {integratedProviders.length === 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-semibold">No BYOK provider keys connected yet</p>
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                Add and enable at least one AI video provider API key in settings to use it here.
              </p>
              <a
                href="/settings/providers"
                className="mt-3 inline-flex rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow hover:opacity-90"
              >
                + Connect API Provider Key
              </a>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  Video Generation Provider (Connected BYOK Only)
                </label>
                <select
                  value={selectedProviderId}
                  onChange={(e) => void handleProviderChange(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                >
                  {integratedProviders.map((p) => (
                    <option key={p.providerId} value={p.providerId}>
                      {p.displayName} ({p.billingClassification.replace(/_/g, ' ')})
                    </option>
                  ))}
                </select>
              </div>

              {isPaidOrUnknown && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
                  <span className="font-semibold">⚠️ Notice:</span> This provider is classified as{' '}
                  <span className="font-semibold uppercase">{selectedProvider?.billingClassification}</span>.
                  Please verify you have appropriate API credits in your provider console.
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  Provider Model
                </label>
                <select
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                >
                  {availableModels.map((m) => (
                    <option key={m.modelId} value={m.modelId}>
                      {m.displayName} ({m.minDurationSeconds}s-{m.maxDurationSeconds}s per clip)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                    Connected BYOK Key
                  </label>
                  <a
                    href="/settings/providers"
                    target="_blank"
                    className="text-[11px] text-primary hover:underline"
                  >
                    + Add New Key
                  </a>
                </div>
                <select
                  value={selectedConnectionId}
                  onChange={(e) => setSelectedConnectionId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                >
                  {providerConnections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName} ({c.maskedKey})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 4: Summary & Generate Script */}
      {step === 4 && (
        <div className="space-y-6">
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              Configuration Summary
            </h3>
            <div className="mt-3 divide-y divide-neutral-100 text-xs dark:divide-neutral-800">
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Prompt:</span>
                <span className="max-w-md text-right font-medium text-neutral-800 dark:text-neutral-200">
                  {prompt}
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Target Duration:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {targetDuration} seconds ({estimateSceneCount(targetDuration)}{' '}
                  {estimateSceneCount(targetDuration) === 1 ? 'scene' : 'scenes'})
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Aspect Ratio:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {aspectRatio}
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Visual Style:</span>
                <span className="font-medium capitalize text-neutral-800 dark:text-neutral-200">
                  {style}
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Provider & Model:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {selectedProvider?.displayName} ({selectedModelId})
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Connected Key:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {selectedConnection?.displayName} ({selectedConnection?.maskedKey})
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Generation Mode:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {referenceImageFile ? `Image-to-Video (${referenceImageFile.name})` : generationMode === 'image_to_video' ? 'Image-to-Video' : 'Text-to-Video'}
                </span>
              </div>
              <div className="flex justify-between py-2">
                <span className="text-neutral-500">Audio & Subtitles:</span>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {audioMode === 'upload' && audioFile
                    ? `Uploaded: ${audioFile.name}`
                    : audioMode === 'tts'
                      ? `BYOK TTS (${ttsProvider} / ${ttsVoice})`
                      : 'None'}
                  {burnSubtitles ? ' • Subtitles ON' : ''}
                </span>
              </div>
            </div>
          </div>

          {/* Live Cost & Quota Preview Card */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Estimated Cost & Quota Preview
              </h3>
              {selectedProvider && (
                <BillingBadge classification={selectedProvider.billingClassification} />
              )}
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-950/60">
                <span className="block text-[11px] text-neutral-500">Expected Scene Requests</span>
                <span className="mt-1 block text-base font-bold text-neutral-900 dark:text-neutral-100">
                  {expectedScenes} {expectedScenes === 1 ? 'clip' : 'clips'}
                </span>
                <span className="text-[10px] text-neutral-500">Up to {clipMaxSec}s per clip</span>
              </div>
              <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-950/60">
                <span className="block text-[11px] text-neutral-500">Estimated Provider Cost</span>
                <span className="mt-1 block text-base font-bold text-neutral-900 dark:text-neutral-100">
                  {baseCostPerSec > 0
                    ? `$${estimatedCostLow.toFixed(2)} – $${estimatedCostHigh.toFixed(2)}`
                    : 'Not available'}
                </span>
                <span className="text-[10px] text-neutral-500">
                  Estimate only ({resolution}, billed by provider)
                </span>
              </div>
              <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-950/60">
                <span className="block text-[11px] text-neutral-500">Quota Status</span>
                <span className="mt-1 block text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  {selectedModel?.freeQuotaEligible
                    ? 'Free-quota eligible'
                    : 'Verify in provider console'}
                </span>
                <span className="text-[10px] text-neutral-500">
                  Live balance not exposed by API
                </span>
              </div>
            </div>

            {isPaidOrUnknown && (
              <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <p className="font-semibold">
                  Explicit Confirmation Required — {selectedProvider?.billingClassification.toUpperCase()} Provider
                </p>
                <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-300">
                  VideoForge AI uses your BYOK key directly and never switches to a platform key. Cost estimates are approximate and not guaranteed billing totals.
                </p>
                <label className="mt-2.5 flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={paidConfirmed}
                    onChange={(e) => setPaidConfirmed(e.target.checked)}
                    className="h-4 w-4 rounded border-amber-400 text-primary focus:ring-primary"
                  />
                  I understand my connected provider account may be billed for these requests.
                </label>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-primary/5 p-4 text-xs text-primary dark:bg-primary/10">
            ✨ Clicking &quot;Generate Video Script&quot; will parse your concept into structured cinematic scenes, narration text, and camera cues ready for your review and approval.
          </div>
        </div>
      )}

      {/* Wizard Footer Controls */}
      <div className="mt-8 flex items-center justify-between border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {step > 1 ? (
          <button
            type="button"
            onClick={() => setStep(step - 1)}
            disabled={loading}
            className="rounded-lg border border-neutral-300 px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            ← Back
          </button>
        ) : (
          <div />
        )}

        {step < 4 ? (
          <button
            type="button"
            onClick={() => {
              if (step === 1 && !prompt.trim()) {
                setError('Please provide a prompt for your video idea');
                return;
              }
              if (
                step === 2 &&
                (!Number.isInteger(targetDuration) ||
                  targetDuration < MIN_DURATION_SEC ||
                  targetDuration > MAX_DURATION_SEC)
              ) {
                setError(
                  `Please enter a whole-number duration between ${MIN_DURATION_SEC} and ${MAX_DURATION_SEC} seconds`,
                );
                return;
              }
              if (step === 3 && (!selectedProviderId || !selectedConnectionId)) {
                setError('Please connect and select a BYOK provider API key before continuing');
                return;
              }
              setError(null);
              setStep(step + 1);
            }}
            disabled={step === 3 && integratedProviders.length === 0}
            className="rounded-lg bg-primary px-5 py-2 text-xs font-medium text-primary-foreground shadow hover:opacity-90 disabled:opacity-50"
          >
            Continue →
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleCreateAndPlan()}
            disabled={loading || (isPaidOrUnknown && !paidConfirmed)}
            className="rounded-lg bg-primary px-6 py-2.5 text-xs font-semibold text-primary-foreground shadow hover:opacity-90 disabled:opacity-50"
          >
            {loading ? 'Generating Script Plan...' : 'Generate Video Script 🎬'}
          </button>
        )}
      </div>
    </div>
  );
}

