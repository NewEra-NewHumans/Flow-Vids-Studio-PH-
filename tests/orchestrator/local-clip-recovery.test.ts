import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SegmentExecutionCoordinator } from '../../src/application/orchestrator/segment-execution-coordinator.js';
import type { ProjectService } from '../../src/application/project-service.js';
import type { SubtitleStudioService } from '../../src/application/subtitle-studio-service.js';
import type { StudioEventHub } from '../../src/application/event-hub.js';
import { AccountCreditLedger } from '../../src/domain/credit-ledger.js';
import type { BrowserServiceRegistry } from '../../src/infrastructure/bridge/browser-service-registry.js';
import type { TabWorkerCluster } from '../../src/infrastructure/bridge/tab-worker-cluster.js';
import type { WsGateway } from '../../src/infrastructure/bridge/ws-gateway.js';
import { buildClipTargetPath } from '../../src/infrastructure/media/clip-relocator.js';
import type { ComponentManager } from '../../src/infrastructure/media/component-manager.js';
import type { PersistenceClient } from '../../src/infrastructure/persistence/persistence-client.js';
import {
  createDefaultBrowserServices,
  DEFAULT_STUDIO_SETTINGS,
  type StudioSettings,
  type VideoProject,
  type VideoSegment,
} from '../../src/shared/types.js';

function makeSegment(overrides: Partial<VideoSegment> = {}): VideoSegment {
  return {
    id: 'seg-1',
    projectId: 'proj-1',
    segmentIndex: 0,
    segmentText: 'hello world this is a test',
    syllableCount: 6,
    targetDurationSec: 4,
    estimatedCredits: 0,
    actualCreditsDelta: null,
    renderedPrompt: 'say hello world',
    customPromptOverride: null,
    startAssetId: null,
    endAssetId: null,
    status: 'needs_check',
    progress: 0,
    assignedClientId: null,
    assignedEmail: 'user@example.com',
    assignedPlatform: 'flow',
    assignedBrowserLabel: null,
    mediaId: 'media-123',
    sourceUrlKey: null,
    videoPath: null,
    actualDurationMs: null,
    awaitingClaim: true,
    failoverNote: null,
    error: '上次生成中断，正在等待认领原片',
    retryCount: 0,
    updatedAt: 1_000,
    ...overrides,
  };
}

function makeProject(outputDir: string, segments: VideoSegment[]): VideoProject {
  return {
    id: 'proj-1',
    orderIndex: 0,
    name: 'Recovery Project',
    sourceType: 'manual',
    languageId: 'fil',
    rawScript: 'hello world this is a test',
    maxSyllablesPerSegment: 38,
    syllablesPerSec: 2.5,
    templateId: 'tpl_fil_general',
    platform: 'flow',
    modelId: 'omni_1_2_flash',
    resolution: '720p',
    aspectRatio: '9:16',
    outputsPerPrompt: 1,
    useEndFrames: false,
    autoGenerateSubtitles: false,
    selected: true,
    status: 'partial_failed',
    estimatedTotalDurationSec: 4,
    estimatedTotalCredits: 0,
    outputDir,
    finalVideoPath: null,
    finalVideoDurationMs: null,
    concatModeUsed: null,
    finalSrtPath: null,
    finalCueCount: null,
    subtitlePresetId: null,
    subtitleCues: [],
    subtitleScriptLines: [],
    subtitleLocked: false,
    error: null,
    assets: [],
    segments,
    createdAt: 1_000,
    updatedAt: 1_000,
  };
}

function generateMp4(outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin', '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', outputPath,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${String(code)}): ${stderr}`));
    });
  });
}

describe('local clip recovery (downloaded clip already in output directory)', () => {
  let tmpRoot: string;

  beforeAll(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'fvs-local-recovery-'));
  });

  afterAll(async () => {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  function createCoordinator(project: VideoProject) {
    const projects = new Map([[project.id, structuredClone(project)]]);
    const settings: StudioSettings = structuredClone(DEFAULT_STUDIO_SETTINGS);
    const projectService = {
      getSettings: () => structuredClone(settings),
      listProjects: () => Array.from(projects.values()).map((p) => structuredClone(p)),
      getProject: (id: string) => {
        const found = projects.get(id);
        return found ? structuredClone(found) : null;
      },
      updateSegmentState: vi.fn(
        async (
          projectId: string,
          segmentId: string,
          updater: (seg: VideoSegment) => VideoSegment,
        ) => {
          const proj = projects.get(projectId);
          if (!proj) return null;
          const idx = proj.segments.findIndex((s) => s.id === segmentId);
          if (idx < 0) return null;
          const nextSeg = updater(structuredClone(proj.segments[idx]!));
          proj.segments[idx] = nextSeg;
          proj.updatedAt = Date.now();
          return { project: structuredClone(proj), segment: structuredClone(nextSeg) };
        },
      ),
    } as unknown as ProjectService;

    const coordinator = new SegmentExecutionCoordinator({
      pauseForVerification: () => undefined,
      projectService,
      subtitleStudioService: {
        inspectSpeechSignals: vi.fn(async () => { throw new Error('no vad in test'); }),
      } as unknown as SubtitleStudioService,
      wsGateway: {
        isClientConnected: vi.fn(() => false),
      } as unknown as WsGateway,
      tabWorkerCluster: {} as TabWorkerCluster,
      serviceRegistry: {
        getServicesForClient: vi.fn(() => createDefaultBrowserServices()),
      } as unknown as BrowserServiceRegistry,
      componentManager: {
        resolvePaths: vi.fn(async () => ({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' })),
      } as unknown as ComponentManager,
      persistence: {
        appendLog: vi.fn(async () => undefined),
        upsertMediaClaims: vi.fn(async () => undefined),
      } as unknown as PersistenceClient,
      eventHub: {
        broadcast: vi.fn(),
        emitNotice: vi.fn(),
      } as unknown as StudioEventHub,
      ledger: new AccountCreditLedger(),
      defaultOutputRootDir: tmpRoot,
      getDriver: vi.fn(),
      getWorker: () => undefined,
      getAllWorkers: () => [],
      getBrowsers: () => [],
      syncWorkerState: vi.fn(),
      getPipelineStatus: () => ({
        running: false, stopping: false, activeProjectIds: [], activeSegmentIds: [],
        queuedSegmentIds: [], totalPendingSegments: 0, totalActiveSegments: 0,
        totalReadySegments: 0, totalFailedSegments: 0, totalOnlineBrowsers: 0,
        totalAvailableCredits: 0, startedAt: null,
      }),
      isPipelineRunning: () => false,
      isPipelineStopping: () => false,
      isShutdown: () => false,
      triggerScheduleTick: vi.fn(),
      registerInFlightTask: vi.fn(),
      unregisterInFlightTask: vi.fn(() => true),
      hasInFlightSegment: () => false,
      getInFlightClientCount: () => 0,
      hasConcurrentFlowActive: () => false,
      maybeAutoReloadExtension: vi.fn(async () => undefined),
      markCanarySegmentSubmitted: vi.fn(),
      promoteCanaryForSegment: vi.fn(),
      clearCanaryForSegment: vi.fn(),
      maybeFinalizeProject: vi.fn(async () => undefined),
      isBatchActive: () => false,
      refreshBatchOnQaReject: vi.fn(),
      notifyBatchWaiters: vi.fn(),
    });
    return { coordinator, projects };
  }

  it('re-claims a landed clip via claimBrowserClipsForProject without any browser', async () => {
    const outputDir = path.join(tmpRoot, 'proj-out-1');
    const segment = makeSegment();
    const project = makeProject(outputDir, [segment]);
    const targetPath = buildClipTargetPath(outputDir, 0, segment.id);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await generateMp4(targetPath);

    const { coordinator, projects } = createCoordinator(project);
    const res = await coordinator.claimBrowserClipsForProject(project.id);

    expect(res.claimedCount).toBe(1);
    expect(res.scannedBrowsers).toBe(0);
    const recovered = projects.get(project.id)!.segments[0]!;
    expect(recovered.status).toBe('ready');
    expect(recovered.videoPath).toBe(targetPath);
    expect(recovered.awaitingClaim).toBe(false);
    expect(existsSync(targetPath)).toBe(true);
  });

  it('does not recover a pristine pending segment or delete its stray file', async () => {
    const outputDir = path.join(tmpRoot, 'proj-out-2');
    const segment = makeSegment({
      status: 'pending',
      awaitingClaim: false,
      mediaId: null,
      assignedEmail: null,
      error: null,
    });
    const project = makeProject(outputDir, [segment]);
    const targetPath = buildClipTargetPath(outputDir, 0, segment.id);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await generateMp4(targetPath);

    const { coordinator, projects } = createCoordinator(project);
    const res = await coordinator.recoverLocalClipsForProject(project.id);

    expect(res.claimedCount).toBe(0);
    expect(projects.get(project.id)!.segments[0]!.status).toBe('pending');
    expect(existsSync(targetPath)).toBe(true);
  });

  it('recovers a pending segment that already burned a retry (transient failure path)', async () => {
    const outputDir = path.join(tmpRoot, 'proj-out-3');
    const segment = makeSegment({
      status: 'pending',
      awaitingClaim: false,
      retryCount: 1,
      error: null,
    });
    const project = makeProject(outputDir, [segment]);
    const targetPath = buildClipTargetPath(outputDir, 0, segment.id);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await generateMp4(targetPath);

    const { coordinator, projects } = createCoordinator(project);
    const res = await coordinator.recoverLocalClipsForProject(project.id);

    expect(res.claimedCount).toBe(1);
    expect(projects.get(project.id)!.segments[0]!.status).toBe('ready');
    expect(existsSync(targetPath)).toBe(true);
  });
});
