import { AssignmentDetection } from '../core/detection/assignment-detection';
import { app, dialog, Menu, net, powerMonitor, safeStorage, shell, type WebContents } from 'electron';
import { autoUpdater } from 'electron-updater';
import { readFile, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { AgentConnections } from '../core/agent/agent-connections';
import { AgentPreferences } from '../core/agent/agent-preferences';
import { readLoginShellVariables } from '../core/agent/login-shell-variables';
import { NodeProcessRunner } from '../core/agent/node-process-runner';
import { AccountRecords } from '../core/account/account-records';
import { FlowAccount, type FlowAccountRecords } from '../core/account/flow-account';
import { HttpSentryApi } from '../core/sentry/http-sentry-api';
import { SentryConnection, type SentryConnectionState } from '../core/sentry/sentry-connection';
import { SentryDetection } from '../core/sentry/sentry-detection';
import { DiagnosisAttachmentFolders } from '../core/sentry/diagnosis-attachments';
import { DraftExportFolder, DraftExports } from '../core/drafts/draft-exports';
import { DiagnosisExports, DiagnosisReportFolder } from '../core/sentry/diagnosis-exports';
import { SentryDiagnoses } from '../core/sentry/sentry-diagnoses';
import { ReproductionMcpLoader } from '../core/reproduction/mcp-loading';
import { ReproductionSettings } from '../core/reproduction/reproduction-settings';
import { osascriptCloner, ReproductionCopies } from '../core/reproduction/reproduction-copies';
import { localPortOpen, Simulators } from '../core/reproduction/simulators';
import { SentryProjects } from '../core/sentry/sentry-projects';
import { SentryTargetAdapter } from '../core/sentry/sentry-target-adapter';
import { readRepoGitState } from '../core/repos/repo-git-state';
import { FlowImageDownloader } from './flow-image-downloader';
import { gitStatusReader } from './git-status';
import { MentionBundles } from '../core/bundles/mention-bundles';
import { BundleRetention } from '../core/bundles/retention';
import { RepoWaitMonitor } from '../core/bundles/repo-wait-monitor';
import { EditorOpener } from '../core/editors/editor-opener';
import { collectBundleContext } from '../core/flow/bundle-context';
import { MentionDetection } from '../core/detection/mention-detection';
import { draftAgentFrom, DraftQueue } from '../core/drafts/draft-queue';
import { DraftSettings } from '../core/drafts/draft-settings';
import { HttpFlowApi } from '../core/flow/http-flow-api';
import { MentionJudge } from '../core/flow/mention-judgement';
import { errorFields } from '../core/logging/logger';
import { LaunchAtLogin } from '../core/onboarding/launch-at-login';
import { ParallelWork } from '../core/generation/parallel-work';
import { Onboarding } from '../core/onboarding/onboarding';
import { Posting } from '../core/posting/posting';
import type { FlowConnection } from '../core/ports/flow-api';
import { RepoMappings } from '../core/repos/repo-mappings';
import { RepoPicker } from '../core/repos/repo-picker';
import { GlobalProblems, type ActiveGlobalProblem, type GlobalProblem } from '../core/problems/global-problems';
import { ManualCheckSession } from '../core/manual-check/manual-check-session';
import { ManualMentionCheck } from '../core/manual-check/manual-mention-check';
import { openAppData, type AppData } from '../core/storage/app-data';
import { MigrationBackups } from '../core/storage/migration-backups';
import { trayIndicator, type TrayIndicatorInput } from '../core/tray-indicator';
import { InAppUpdate } from '../core/update/in-app-update';
import { UpdateRestart } from '../core/update/update-restart';
import { checkInstallLocation, macBundlePathOf, type BlockedLocationReason } from '../core/update/install-location';
import { UPDATE_PUBLIC_KEYS } from '../core/update/update-public-keys.mts';
import { globalProblemText, type GlobalProblemText } from '../shared/global-problem-text';
import { APP_ID, appPlatform, applyAppIdentity, dataFolderPath, logsFolderPath } from './app-identity';
import { createAppLogger } from './app-logger';
import { AppWindows } from './app-windows';
import { editorSystem } from './editor-system';
import { globalProblemSnapshot, projectLookup, registerIpc } from './ipc';
import { flowUrlOf } from './review-snapshot';
import { OsNotifier } from './os-notifier';
import { ReviewSections } from './review-sections';
import { hardenRenderers } from './security';
import { systemClock } from './system-clock';
import { AppTray, type TrayView } from './tray';
import { UnsentDirectiveStore } from './unsent-directives';
import { electronUpdateFeed } from './update-feed';

/** 트레이 아이콘. 변수로 붙잡아 두지 않으면 가비지 컬렉션으로 사라진다. */
let tray: AppTray | null = null;
/** 작은 창과 설정 창. */
let windows: AppWindows | null = null;
/** 형식 검사를 마친 설정과 상태 저장소. */
let appData: AppData | null = null;
/** 멘션 묶음. 끝낼 때 맡긴 저장(편집기 내용 등)이 끝나기를 기다린다. */
let bundles: MentionBundles | null = null;
/** 멘션 감지. 끝낼 때 폴링을 멈춘다. */
let detection: MentionDetection | null = null;
/** 초안 대기열. 끝낼 때 실행 중인 에이전트의 프로세스 트리를 끝낸다. */
let drafts: DraftQueue | null = null;
/** 게시. 끝낼 때 카운트다운을 멈춘다. */
let posting: Posting | null = null;
/** 처리됨 목록 정리. 끝낼 때 다음 정리를 멈춘다. */
let retention: BundleRetention | null = null;
/** 저장소 대기 묶음의 자동 재개. 끝낼 때 다음 확인을 멈춘다. */
let repoWait: RepoWaitMonitor | null = null;
/** Sentry 오류 이슈 감지. 끝낼 때 폴링을 멈춘다. */
let sentryDetection: SentryDetection | null = null;
/** 저장소 대기 진단의 자동 재개. 끝낼 때 다음 확인을 멈춘다. */
let sentryRepoWait: RepoWaitMonitor | null = null;
/** 앱 내 업데이트. 끝낼 때 다음 확인을 멈춘다. 소스 실행에서는 없다. */
let appUpdate: InAppUpdate | null = null;
/** 앱 내 업데이트의 다시 시작. 작은 창이 닫히면 다시 시작 확인 화면을 거둔다. 소스 실행에서는 없다. */
let appRestart: UpdateRestart | null = null;
/** 마이그레이션 전 사본 정리. 끝낼 때 다음 정리를 멈춘다. */
let migrationBackups: MigrationBackups | null = null;

applyAppIdentity();

/** 진단 로거. 로그 폴더가 정해진 뒤에 만든다. */
const logger = createAppLogger();

// 이미 켜진 앱이 있으면 그 앱의 작은 창을 띄우고 이 실행은 끝낸다.
if (app.requestSingleInstanceLock()) {
  start();
} else {
  app.quit();
}

/** 앱을 트레이 상주 앱으로 시작한다. */
function start(): void {
  app.enableSandbox();

  app.on('second-instance', () => windows?.openPopover());
  // 트레이 앱이라 창이 모두 닫혀도 종료하지 않는다. 종료는 트레이 메뉴의 "종료"로만 한다.
  app.on('window-all-closed', () => {});
  /** 끝내기 전 정리의 단계. 정리를 마치면 종료를 더 막지 않는다. */
  let quitStage: 'running' | 'preparing' | 'prepared' = 'running';
  // 확인 창 없이 끝내되, 끊을 일을 정리할 때까지 종료를 미룬다. 정리하는 사이에 다시 끝내려 해도 한 번만 정리하고, 마치면 다시 끝낸다.
  app.on('before-quit', (event) => {
    if (quitStage === 'prepared') return;
    event.preventDefault();
    if (quitStage === 'preparing') return;
    quitStage = 'preparing';
    void prepareQuit().finally(() => {
      quitStage = 'prepared';
      app.quit();
    });
  });
  // 정리를 마친 뒤 state.db를 닫아 WAL 내용을 본 파일에 반영한다.
  app.on('will-quit', () => {
    appData?.close();
    appData = null;
  });

  void app.whenReady().then(async () => {
    hardenRenderers();
    applyApplicationMenu();
    // 설치본은 LSUIElement로 Dock 아이콘이 없다. 소스 실행도 같게 맞춘다.
    app.dock?.hide();
    logStartup();

    appData = await openDataOrQuit();
    if (!appData) return;

    /**
     * OS 알림. 누르면 작은 창을 띄우고, 알림이 가리키는 Flow 초안이나 Sentry 진단이 있으면 그 대상을 연다.
     */
    const notifier = new OsNotifier((target) => {
      if (target?.kind === 'diagnosis') windows?.openDiagnosis(target.id);
      else windows?.openPopover(target?.kind === 'draft' ? target.id : null);
    }, logger);
    /** 감지를 멈추게 하는 전역 문제. 알림을 누르면 띠가 보이는 작은 창을 띄운다. */
    const globalProblems = new GlobalProblems({
      notifier,
      clock: systemClock,
      logger,
      notificationFor: (problem) => {
        /** 띠와 같은 문구. */
        const text = problemText(problem);
        return { title: text.title, body: text.message };
      },
    });

    /**
     * 계정마다 보관하는 Flow 기록을 오가는 일. 묶음·초안 대기열·게시가 만들어진 뒤에 정해지므로, 계정 바꾸기는 그때까지 이 자리를 거친다.
     * 키 확인은 설정 창에서만 시작하고 설정 창은 아래 연결을 마친 뒤에 열 수 있으므로, 정해지기 전에 불리지 않는다.
     */
    let accountRecords: FlowAccountRecords | null = null;
    /** 설정 창 "Flow 계정" 칸의 키 확인과 계정. Flow 요청은 OS 프록시와 인증서 설정을 따르는 Chromium 네트워크로 보낸다. */
    const flowAccount = new FlowAccount({
      connectFlow: (apiKey) => new HttpFlowApi({ apiKey, fetch: net.fetch, clock: systemClock }),
      secretStore: appData.secretStore,
      stateStore: appData.stateStore,
      records: {
        isStored: (userId) => requireRecords(accountRecords).isStored(userId),
        switchTo: (account) => requireRecords(accountRecords).switchTo(account),
        resume: () => requireRecords(accountRecords).resume(),
      },
      clock: systemClock,
      logger,
      problems: globalProblems,
    });
    await flowAccount.load();
    /** 설정 창 "Sentry" 칸의 토큰 확인과 조직. 토큰 문제는 Sentry 전역 문제만 올려 Flow 감지와 Flow 초안을 멈추지 않는다. Sentry 요청도 Chromium 네트워크로 보낸다. */
    const sentryConnection = new SentryConnection({
      connectSentry: (token) => new HttpSentryApi({ token, fetch: net.fetch, clock: systemClock }),
      tokenStore: appData.sentryTokenStore,
      settingsStore: appData.settingsStore,
      logger,
      problems: globalProblems,
    });
    await sentryConnection.load();
    /** 진단 첨부 파일 폴더. 완료함에서 사라질 때 그 진단의 폴더를 지우고, 앱을 켤 때 표에 없는 진단의 폴더를 치운다. */
    const attachmentFolders = new DiagnosisAttachmentFolders(dataFolderPath());
    /**
     * 감지한 Sentry 진단. 저장소 대기 진단은 프로젝트 단위로 알리고 매핑이나 폴더가 생기면 대기로 돌린다. 진단 실행은 생성 대기열의 Sentry 어댑터가 한다.
     * 저장소 해석과 등록 확인은 아래 프로젝트 등록에 묻는다. 둘 다 등록을 만든 뒤에만 불린다.
     */
    const sentryDiagnoses: SentryDiagnoses = new SentryDiagnoses({
      store: appData.sentryStore,
      notifier,
      logger,
      clock: systemClock,
      removeAttachments: (diagnosisId) => attachmentFolders.remove(diagnosisId),
      replaceAttachments: (diagnosisId, staged) => attachmentFolders.replace(diagnosisId, staged),
      discardAttachments: (staged) => attachmentFolders.discard(staged),
      resolveRepo: (projectId) => sentryProjects.resolveRepo(projectId),
      isRegistered: (registration) => sentryProjects.isRegistered(registration),
      isProjectRegistered: (projectId) => sentryProjects.has(projectId),
    });
    /** 진단할 Sentry 프로젝트의 등록과 저장소 매핑. 등록을 풀면 그 프로젝트의 감지 기록과 기다리던 진단을 치운다. */
    const sentryProjects: SentryProjects = new SentryProjects({
      connectSentry: (token) => new HttpSentryApi({ token, fetch: net.fetch, clock: systemClock }),
      connection: sentryConnection,
      settingsStore: appData.settingsStore,
      clock: systemClock,
      logger,
      platform: process.platform,
      onUnregistered: (projectId) => sentryDiagnoses.removeProject(projectId),
    });
    await sentryProjects.load();
    await sentryDiagnoses.load();
    /** 보고서를 내보낼 폴더. 고르지 않았으면 사용자 문서 폴더 아래 `Stardraft/Reports/Sentry`다. */
    const reportFolder = new DiagnosisReportFolder({
      settingsStore: appData.settingsStore,
      defaultFolder: join(app.getPath('documents'), 'Stardraft', 'Reports', 'Sentry'),
      logger,
    });
    await reportFolder.load();
    /** 진단 보고서를 마크다운 파일로 내보낸다. 첨부는 앱 데이터의 진단별 폴더에서 복사한다. */
    const diagnosisExports = new DiagnosisExports({
      diagnoses: sentryDiagnoses,
      folder: reportFolder,
      attachments: { dirOf: (id) => attachmentFolders.dirOf(id), list: (id) => attachmentFolders.list(id) },
      clock: systemClock,
      // 파일 관리자(Finder, 탐색기)가 앞으로 나오고 그 파일이 선택된다.
      reveal: (path) => shell.showItemInFolder(path),
      logger,
    });
    // 목록에서 사라진 진단의 첨부 폴더가 지우다 만 채 남았을 수 있어 표에 없는 폴더를 치운다. 실패해도 앱을 막지 않는다.
    void attachmentFolders
      .removeUnknown(sentryDiagnoses.ids())
      .catch((error: unknown) => logger.warn('sentry-diagnoses.attachments-sweep-failed', errorFields(error)));

    /** 작은 창과 설정 창. 콜백 안에서 `null` 검사를 하지 않으려고 지역 상수로도 잡는다. */
    const appWindows = new AppWindows(() => tray?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 }, {
      // 설정 창을 닫으면 그 창에서 시작한 키 확인과 확인을 기다리던 계정 바꾸기를 그만둔다.
      onSettingsClosed: () => {
        flowAccount.cancelKeyCheck();
        sentryConnection.cancelTokenCheck();
      },
      // 다시 시작 확인 화면을 띄운 작은 창을 닫으면 [나중에]와 같다.
      onPopoverClosed: () => appRestart?.cancelConfirm(),
    });
    windows = appWindows;
    /**
     * 에이전트 연결 확인. 이 OS의 후보 에이전트(macOS는 Claude Code와 Codex, Windows는 Claude Code)마다 하나씩 두고,
     * 앱을 시작할 때와 설정 "에이전트" 칸을 열 때 돈다. 실행기도 각 확인이 찾은 CLI와 환경을 쓴다.
     */
    const agentConnections = new AgentConnections({
      platform: process.platform,
      env: process.env,
      homeDir: app.getPath('home'),
      loginShell: loginShellPath(),
      runner: new NodeProcessRunner(),
      settingsStore: appData.settingsStore,
      logger,
      problems: globalProblems,
      checkDir: join(dataFolderPath(), 'agent-check'),
    });
    /** 설정 "에이전트" 칸의 기본 에이전트와 모델 선택. 연결된 에이전트는 연결 확인에서 읽는다. */
    const agentPreferences = new AgentPreferences({
      settingsStore: appData.settingsStore,
      logger,
      connectedAgents: () => agentConnections.connectedAgents(),
      listedModels: (agent) => agentConnections.models(agent),
    });
    await agentPreferences.load();
    /** 설정 "저장소" 칸의 저장소 매핑. 참여 Flow 프로젝트 목록은 지금 쓰는 키로 받는다. */
    /** 지금 쓰는 키로 Flow 연결을 만든다. 쓸 키가 없으면 `null`. */
    const connectCurrentFlow = (): FlowConnection | null => {
      /** 지금 쓰는 키. */
      const apiKey = flowAccount.apiKey();
      if (apiKey === null) return null;
      return {
        api: new HttpFlowApi({ apiKey, fetch: net.fetch, clock: systemClock }),
        reportKeyRejected: () => flowAccount.reportKeyRejected(apiKey),
      };
    };
    const repoMappings = new RepoMappings({ settingsStore: appData.settingsStore, logger, connectFlow: connectCurrentFlow });
    await repoMappings.load();
    /** Claude Code 설정 파일(`~/.claude.json`, 설정 폴더를 바꿨으면 그 폴더의 것). 재현 도구 목록과 재현에 싣는 MCP가 읽는다. */
    const readClaudeConfig = () => readJsonFile(join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), '.claude.json'));
    /** Codex CLI와 자식 환경. 아직 찾지 못했으면 `null`. */
    const codexLaunch = () => {
      /** Codex 연결 확인. */
      const connection = agentConnections.get('codex');
      /** Codex CLI 경로. */
      const cliPath = connection?.state().details.cliPath ?? null;
      /** 자식 환경. */
      const env = connection?.processEnv() ?? null;
      return cliPath !== null && env ? { cliPath, env } : null;
    };
    /** 설정 "에이전트" 칸 `재현` 탭의 재현 도구 권한. 설정만 다루고 실행은 하지 않는다. 재현 허용은 Sentry 프로젝트 등록이 맡는다. */
    const reproduction = new ReproductionSettings({
      settingsStore: appData.settingsStore,
      logger,
      platform: process.platform,
      // Claude Code의 로컬 범위 서버는 저장소 경로로 찾으므로 Flow 매핑과 Sentry 매핑의 저장소를 모두 넘긴다.
      mappedRepoPaths: () => [
        ...repoMappings.state().mappings.flatMap((mapping) => mapping.repos.map((repo) => repo.path)),
        ...sentryProjects.state().projects.flatMap((project) => (project.repo ? [project.repo.path] : [])),
      ],
      readClaudeConfig,
      runner: new NodeProcessRunner(),
      codexLaunch,
      cwd: dataFolderPath(),
    });
    await reproduction.load();
    /** 감지한 멘션 묶음. 작은 창 대기열, 펼친 창 목록, 트레이 표시, 초안 준비됨·저장소 확인 필요 OS 알림이 따른다. */
    const mentionBundles = new MentionBundles({
      stateStore: appData.stateStore,
      notifier,
      clock: systemClock,
      logger,
      // 이미 답함에서 되돌릴 때 그때 Flow에 있는 내 답을 지금 키로 조회한다.
      findMyAnswers: async (place) => {
        /** 지금 키로 만든 Flow 연결. */
        const flow = connectCurrentFlow();
        /** 키 확인에 성공한 계정. */
        const account = flowAccount.state().account;
        if (!flow || !account) return null;
        return new MentionJudge(flow.api, account.userId).myAnswers(place, [account.userId]);
      },
      // 초안을 만들거나 변화를 감시할 묶음의 맥락과 묶음 자리의 내 답을 지금 키로 새로 조회한다.
      collectContext: async (bundle) => {
        /** 지금 키로 만든 Flow 연결. */
        const flow = connectCurrentFlow();
        /** 키 확인에 성공한 계정. 내 답을 찾을 때 쓴다. */
        const account = flowAccount.state().account;
        if (!flow || !account) return null;
        /** 조회한 결과. */
        const result = await collectBundleContext(flow.api, bundle, systemClock.now(), [account.userId]);
        if (!result.ok && result.failure.kind === 'unauthorized') flow.reportKeyRejected();
        return result;
      },
      resolveRepos: (projectId) => repoMappings.resolve(projectId),
      projectTitleOf: (projectId) => repoMappings.loadedProjectTitle(projectId),
    });
    await mentionBundles.load();
    bundles = mentionBundles;
    // 앱이 꺼지며 끊긴 묶음을 정리한다. 카운트다운 중이던 게시는 준비됨으로 돌린다.
    await mentionBundles.recoverAfterRestart().catch((error: unknown) => logger.error('bundle.restart-recovery-failed', errorFields(error)));
    // 자동 선택 때문에 멈췄던 묶음을 저장소 매핑 기준으로 한 번 다시 판정한다. 대기열을 시작하기 전에 해야 옛 묶음이 멈춘 채 남지 않는다.
    await mentionBundles.reconcileRepoStates().catch((error: unknown) => logger.error('bundle.repo-state-reconcile-failed', errorFields(error)));
    // 저장소 매핑 필요·저장소 확인 필요 묶음이 읽을 저장소를 얻었는지 앱을 켤 때, 매핑이 바뀔 때, 절전에서 깰 때, 폴더 없음이 있는 동안 60초마다 확인해 재개한다.
    /** 저장소 대기 묶음을 재개하는 감시. 앱을 켤 때 시작하고, 매핑이 바뀔 때와 절전에서 깰 때 지금 확인한다. */
    const repoWaitMonitor = new RepoWaitMonitor({ bundles: mentionBundles, clock: systemClock, logger });
    repoWait = repoWaitMonitor;
    repoWaitMonitor.start();
    repoMappings.onChange(() => repoWaitMonitor.checkNow());
    /** 저장소 대기 진단을 재개하는 감시. 묶음과 같은 때(앱을 켤 때, 매핑이 바뀔 때, 절전에서 깰 때, 폴더 없음이 있는 동안 60초마다) 다시 판정한다. */
    const sentryRepoWaitMonitor = new RepoWaitMonitor({ bundles: sentryDiagnoses, clock: systemClock, logger });
    sentryRepoWait = sentryRepoWaitMonitor;
    sentryRepoWaitMonitor.start();
    sentryProjects.onChange(() => sentryRepoWaitMonitor.checkNow());
    // 처리한 지 7일이 된 묶음과 완료한 지 7일이 된 진단을 지금 정리하고, 그 뒤 하루에 한 번 정리한다.
    retention = new BundleRetention({ bundles: mentionBundles, diagnoses: sentryDiagnoses, clock: systemClock, logger });
    retention.start();
    /** 진단 보고서와 초안에 남길 커밋하지 않은 변경 유무를 읽는다. */
    const readGitStatus = gitStatusReader(process.platform);
    /**
     * 재현하는 진단의 사본. 홈 밖인 OS 임시 폴더에 둔다(Codex 권한 프로필은 홈 아래의 `.env`만 막을 수 있어, 사본의 `.env`를 열려면 사본이 홈 밖이어야 한다).
     * 앱을 켤 때 지난 실행이 남긴 사본을 비운다. 기다리지 않는다.
     */
    const reproductionCopies = new ReproductionCopies({
      root: join(app.getPath('temp'), 'stardraft-reproduction'),
      clone: osascriptCloner(new NodeProcessRunner()),
      logger,
    });
    void reproductionCopies.sweep();
    /** 설정 저장소. 나중에 부르는 함수에서도 쓴다. */
    const settingsStore = appData.settingsStore;
    /**
     * 재현하는 진단에 싣는 MCP. 실행할 때마다 실행하는 CLI의 정의와 재현 도구 권한을 다시 읽고,
     * 정의가 참조한 변수만 로그인 셸에서 읽는다. 정의와 값은 디스크와 로그에 남기지 않는다.
     */
    const reproductionMcp = new ReproductionMcpLoader({
      tools: async () => (await settingsStore.load()).reproductionTools,
      readClaudeConfig,
      readProjectFile: (repoPath) => readJsonFile(join(repoPath, '.mcp.json')),
      runner: new NodeProcessRunner(),
      codexLaunch,
      cwd: dataFolderPath(),
      readVariables: (names) =>
        readLoginShellVariables({
          runner: new NodeProcessRunner(),
          shell: loginShellPath(),
          env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
          cwd: app.getPath('home'),
          names,
        }),
      logger,
    });
    /** 지금 쓸 수 있는 에이전트 CLI의 자식 환경. 시뮬레이터 정리가 adb를 찾는 데 쓴다. */
    const agentEnv = () => agentConnections.get('claude-code')?.processEnv() ?? agentConnections.get('codex')?.processEnv() ?? null;
    /** 재현하는 진단이 새로 켠 시뮬레이터·에뮬레이터 정리. */
    const simulators = new Simulators({ runner: new NodeProcessRunner(), env: agentEnv, isPortOpen: localPortOpen, logger });
    /** 설정 "에이전트" 칸 `병렬 작업` 탭의 병렬 작업 수. 초안 대기열이 다음 실행을 꺼낼 때마다 읽는다. */
    const parallelWork = new ParallelWork({ settingsStore: appData.settingsStore, logger });
    await parallelWork.load();
    /**
     * 초안 대기열. 생성 중 묶음을 기본 에이전트로 병렬 작업 수만큼 함께 실행한다. 실행마다 직전에 CLI 버전을 확인하고,
     * 에이전트 연결이 없거나 전역 실패면 연결될 때까지 멈춘다.
     */
    const draftQueue = new DraftQueue({
      bundles: mentionBundles,
      // 연결된 에이전트가 없으면 기본 에이전트가 없어 기다린다.
      agent: () => draftAgentFrom(agentPreferences.state(), agentConnections.all),
      onAgentChange: (listener) => unsubscribeAll([agentConnections.onChange(listener), agentPreferences.onChange(listener)]),
      parallelWork,
      // "키 확인 필요"인 동안은 맥락을 조회할 수 없어 Flow 묶음만 멈춘다(Flow 어댑터 멈춤). 키를 다시 넣어 풀리면 다시 돈다.
      flowKeyUsable: () => flowAccount.apiKey() !== null && !globalProblems.has('flow-key'),
      onFlowKeyChange: (listener) => unsubscribeAll([globalProblems.onChange(listener), flowAccount.onChange(listener)]),
      settingsStore: appData.settingsStore,
      // 대기열을 바뀔 때마다 남겨, 앱이 꺼진 뒤 다시 켤 때 그 순서와 자리로 돈다.
      stateStore: appData.stateStore,
      myName: () => flowAccount.state().account?.name || null,
      projectTitle: (projectId) => repoMappings.projectTitle(projectId),
      repoState: (repository) => readRepoGitState(repository, readGitStatus),
      clock: systemClock,
      logger,
      // Sentry 진단도 같은 대기열에서 병렬 작업 수를 함께 쓴다. 토큰 문제와 Sentry 미도달은 Sentry 어댑터만 멈춘다.
      extraAdapters: [
        new SentryTargetAdapter({
          diagnoses: sentryDiagnoses,
          projects: sentryProjects,
          connection: sentryConnection,
          connectSentry: (token) => new HttpSentryApi({ token, fetch: net.fetch, clock: systemClock }),
          settingsStore: appData.settingsStore,
          repoState: (repository) => readRepoGitState(repository, readGitStatus),
          exportFileExists: (path) => stat(path).then(
            (info) => info.isFile(),
            () => false,
          ),
          clock: systemClock,
          logger,
          // 재현 허용이 켜진 Sentry 프로젝트(macOS)의 진단은 사본에서 재현한다. 재현하는 진단은 한 번에 하나만 돈다.
          reproduction: {
            copies: reproductionCopies,
            devices: simulators,
            attachments: attachmentFolders,
            mcp: (agent, sourceRoot) => reproductionMcp.load(agent, sourceRoot),
          },
        }),
      ],
    });
    drafts = draftQueue;
    /** 설정 "초안" 칸의 추가 지침과 비밀 파일 패턴. 패턴을 추가하면 실행 중인 실행을 다시 돌리고 게시하지 않은 초안을 다시 검사한다. */
    const draftSettings = new DraftSettings({ settingsStore: appData.settingsStore, logger, drafts: draftQueue, bundles: mentionBundles });
    await draftSettings.load();
    /** 저장소 선택 창. "저장소를 골라 만들기"와 "다른 저장소로 다시 만들기"가 같이 쓴다. */
    const repoPicker = new RepoPicker({
      bundle: (bundleId) => mentionBundles.get(bundleId),
      mappings: repoMappings,
      regenerate: (bundleId, repos) => draftQueue.regenerateWithRepos(bundleId, repos),
    });
    mentionBundles.onChange(() => repoPicker.bundlesChanged());
    /** [게시]. 5초 카운트다운 뒤 지금 키로 묶음 자리에 댓글이나 대댓글을 단다. */
    const bundlePosting = new Posting({
      bundles: mentionBundles,
      connectFlow: connectCurrentFlow,
      myUserId: () => flowAccount.state().account?.userId ?? null,
      clock: systemClock,
      logger,
    });
    posting = bundlePosting;
    // 다른 계정의 키로 바꾸면 지금 계정의 생성·게시 대기를 멈추고 기록을 보관한 뒤, 새 계정의 보관한 기록을 이어 쓴다.
    accountRecords = new AccountRecords({
      bundles: mentionBundles,
      drafts: draftQueue,
      posting: bundlePosting,
      stateStore: appData.stateStore,
      settingsStore: appData.settingsStore,
      logger,
    });
    // 키를 처음 연결하거나 다른 계정으로 바꾸면 그 계정의 참여 Flow 프로젝트 목록을 다시 받는다.
    /** 목록을 받은 계정의 사용자 ID. */
    let projectsAccountId = flowAccount.state().account?.userId ?? null;
    flowAccount.onChange(({ account }) => {
      if ((account?.userId ?? null) === projectsAccountId) return;
      projectsAccountId = account?.userId ?? null;
      void repoMappings.refresh();
    });
    /** 설정 "일반" 칸의 로그인 시 자동 시작. [감지 시작]이 켠다. */
    const launchAtLogin = new LaunchAtLogin({ settingsStore: appData.settingsStore, logger, applyToSystem: applyLoginItem });
    await launchAtLogin.load();
    /** 근거의 "에디터에서 열기". 기억한 에디터를 읽고 이 PC의 에디터를 찾아 둔다. */
    const editorOpener = new EditorOpener({ settingsStore: appData.settingsStore, logger, system: editorSystem() });
    void editorOpener.refresh().catch((error: unknown) => logger.warn('editor.refresh-failed', errorFields(error)));
    /** 필수 설정과 [감지 시작]. 각 칸의 모듈이 저장한 상태에서 필수 항목을 읽는다. */
    const onboarding = new Onboarding({
      settingsStore: appData.settingsStore,
      stateStore: appData.stateStore,
      notifier,
      logger,
      launchAtLogin,
      connectFlow: connectCurrentFlow,
      // 설정 창을 닫을 때 Dock 아이콘을 숨기므로, 작은 창은 설정 창이 다 닫힌 뒤에 띄운다.
      showDetectionStarted: async () => {
        await appWindows.closeSettings();
        appWindows.openPopover();
      },
      setupInputs: () => ({
        // Flow 계정은 감지할 대상(선택)이다. 필수 설정은 에이전트 연결 하나다.
        keyVerified: flowAccount.state().account !== null && !globalProblems.has('flow-key'),
        sentryConnected: isSentryUsable(sentryConnection.state()),
        // 하나라도 연결되면 연결됨이다. 시작할 때 연결 확인이 돌기 전도 확인 중으로 본다.
        agent: agentConnections.setupStatus(),
      }),
    });
    await onboarding.load();
    // 필수 설정과 감지할 대상의 입력이 바뀔 때마다 온보딩 상태를 다시 본다.
    /** 온보딩 상태를 다시 본다. */
    const refreshOnboarding = () => onboarding.refresh();
    flowAccount.onChange(refreshOnboarding);
    sentryConnection.onChange(refreshOnboarding);
    globalProblems.onChange(refreshOnboarding);
    agentConnections.onChange(refreshOnboarding);
    /** 담당 업무 감지 상태를 읽을 저장소. 함수 안에서는 `appData`가 null이 아님을 알 수 없어 따로 잡아 둔다. */
    const assignmentStateStore = appData.stateStore;
    /** 최근 멘션 확인. 감지에서 빠진 멘션까지 지금 키로 최근 멘션을 불러오고, 고른 멘션으로 게시할 수 있는 수동 요청 묶음을 만든다. */
    const manualCheck = new ManualCheckSession({
      check: new ManualMentionCheck({
        bundles: mentionBundles,
        connectFlow: connectCurrentFlow,
        account: () => flowAccount.state().account,
        assignmentState: () => assignmentStateStore.getAssignmentState(),
        projectTitle: (projectId) => repoMappings.projectTitle(projectId),
        clock: systemClock,
        logger,
      }),
      // 감지를 시작했고 Flow 키를 쓸 수 있어야 연다. 키는 확인을 마쳤고 Flow가 거부하지 않은 것이다.
      canOpen: () => onboarding.state().detectionStarted && flowAccount.state().account !== null && !globalProblems.has('flow-key'),
      // 설정 창에서 골라도 묶음은 작은 창에서 검토하므로 작은 창을 열어 그 묶음을 보인다.
      showBundle: (bundleId) => appWindows.openPopover(bundleId),
    });
    /** electron-updater로 공개 Release에서 새 버전을 찾고 받고 설치하는 업데이트 피드. 설치본에서만 만든다. */
    const updateFeed = app.isPackaged ? electronUpdateFeed(autoUpdater, logger) : null;
    /**
     * 앱 내 업데이트. 공개 Release에서 새 버전을 확인해 받고, 서명을 확인한 뒤 설치 준비됨으로 둔다.
     * 소스에서 실행할 때는 끈다. electron-updater도 설치본에서만 확인한다.
     */
    const inAppUpdate = updateFeed
      ? new InAppUpdate({
          feed: updateFeed,
          currentVersion: app.getVersion(),
          publicKeys: UPDATE_PUBLIC_KEYS,
          checkLocation: checkAppLocation,
          stateStore: appData.stateStore,
          clock: systemClock,
          logger,
        })
      : null;
    appUpdate = inAppUpdate;
    /**
     * 앱 내 업데이트의 다시 시작. 사용자가 [다시 시작]을 누를 때만 설치한다. macOS는 먼저 작은 창에 확인 화면을 띄우고,
     * 에이전트 실행·게시 카운트다운·게시 요청이 끝날 때까지 미룬다. 켤 때 앞선 업데이트 시도로 설치 실패와 업데이트 직후 첫 실행을 정한다.
     */
    const updateRestart =
      updateFeed && inAppUpdate
        ? new UpdateRestart({
            update: inAppUpdate,
            feed: updateFeed,
            currentVersion: app.getVersion(),
            confirmsBeforeRestart: process.platform === 'darwin',
            activity: {
              blockers: () => ({ drafting: draftQueue.isRunning(), posting: bundlePosting.isActive() }),
              onChange: (listener) => unsubscribeAll([draftQueue.onChange(listener), bundlePosting.onChange(listener)]),
              holdDrafts: (held) => draftQueue.holdForRestart(held),
            },
            // 편집기 내용은 바뀔 때마다 묶음에 맡겨 저장하므로, 맡긴 저장이 끝나기를 기다린다.
            saveEdits: () => mentionBundles.whenIdle(),
            stateStore: appData.stateStore,
            clock: systemClock,
            logger,
          })
        : null;
    await updateRestart?.load();
    appRestart = updateRestart;
    // 메뉴나 설정 창에서 [다시 시작]을 눌러도 확인 화면은 작은 창에 띄운다. 메뉴 막대 앱이라 앞으로 가져와야 작은 창이 바로 닫히지 않는다.
    /** 작은 창에 띄운 확인 화면의 버전. 같은 확인 화면을 거듭 띄우지 않으려고 둔다. */
    let shownConfirm: string | null = null;
    updateRestart?.onChange(({ restartConfirm }) => {
      if (restartConfirm && restartConfirm !== shownConfirm) {
        if (process.platform === 'darwin') app.focus({ steal: true });
        appWindows.openPopover();
      }
      shownConfirm = restartConfirm;
    });
    /** 초안을 내보낼 폴더. 고르지 않았으면 사용자 문서 폴더 아래 `Stardraft/Reports/Flow`다. */
    const draftFolder = new DraftExportFolder({
      settingsStore: appData.settingsStore,
      defaultFolder: join(app.getPath('documents'), 'Stardraft', 'Reports', 'Flow'),
      logger,
    });
    await draftFolder.load();
    /** Flow 초안을 작업 지시서 파일로 내보낸다. */
    const draftExports = new DraftExports({
      bundles: mentionBundles,
      folder: draftFolder,
      sourceOf: (bundle) => {
        /** 참여 목록에서 찾은 Flow 프로젝트를 돌려주는 함수. */
        const projectOf = projectLookup(repoMappings);
        return { projectTitle: projectOf(bundle.projectId)?.title || null, url: flowUrlOf(bundle, projectOf) };
      },
      imageDownloader: new FlowImageDownloader({ fetch: net.fetch, clock: systemClock }),
      clock: systemClock,
      reveal: (path) => shell.showItemInFolder(path),
      logger,
    });
    registerIpc({
      windows: appWindows,
      logger,
      flowAccount,
      sentryConnection,
      sentryProjects,
      reproduction,
      sentryDiagnoses,
      diagnosisExports,
      draftExports,
      reportFolder,
      draftFolder,
      globalProblems,
      agentConnections,
      agentPreferences,
      repoMappings,
      onboarding,
      launchAtLogin,
      bundles: mentionBundles,
      drafts: draftQueue,
      posting: bundlePosting,
      repoPicker,
      reviewSections: new ReviewSections(),
      unsentDirectives: new UnsentDirectiveStore(),
      editorOpener,
      manualCheck,
      draftSettings,
      parallelWork,
      notifier,
      inAppUpdate,
      updateRestart,
    });
    /** 담당 업무 후보를 직접 멘션과 별도로 판정한다. */
    const assignmentDetection = new AssignmentDetection({ stateStore: appData.stateStore, bundles: mentionBundles,
      clock: systemClock, connectFlow: connectCurrentFlow });
    /**
     * 알림 폴링과 멘션 판정. 감지를 시작한 뒤 쓸 수 있는 키가 있을 때만 돈다. 판정을 통과한 멘션은 멘션 묶음에 넣고,
     * 폴링마다 사용자 행동을 기다리는 묶음의 Flow 내용을 다시 조회한다(준비된 뒤의 변화 감시).
     */
    const mentionDetection = new MentionDetection({
      assignments: assignmentDetection,
      stateStore: appData.stateStore,
      bundles: mentionBundles,
      clock: systemClock,
      logger,
      connectFlow: connectCurrentFlow,
    });
    detection = mentionDetection;
    /** 폴링을 마지막으로 시작한 키. 같은 키로 거듭 시작하지 않으려고 둔다. */
    let detectionKey: string | null = null;
    /**
     * 감지를 시작했고 쓸 수 있는 키가 있으면 폴링을 시작한다. [감지 시작] 직후, 앱 시작 때 저장된 키를 읽은 뒤,
     * 키를 새로 확인했을 때(다른 계정이면 그 계정의 기준점에서 72시간 안의 멘션만 이어 받음), "키 확인 필요"가 풀렸을 때 바로 조회하며 시작한다.
     */
    const syncDetection = () => {
      /** 지금 쓰는 키. "키 확인 필요"가 있으면 쓰지 않는다. */
      const apiKey = globalProblems.has('flow-key') ? null : flowAccount.apiKey();
      if (!onboarding.state().detectionStarted || apiKey === null) {
        detectionKey = null;
        return;
      }
      if (apiKey === detectionKey) return;
      detectionKey = apiKey;
      void mentionDetection.start();
    };
    onboarding.onChange(syncDetection);
    flowAccount.onChange(syncDetection);
    globalProblems.onChange(syncDetection);
    /** Sentry 오류 이슈 감지. 감지를 시작했고 "토큰 확인 필요"가 없는 토큰이 있을 때 5분마다 조회한다. Flow 감지와 따로 돈다. */
    const sentryErrorDetection = new SentryDetection({
      connectSentry: (token) => new HttpSentryApi({ token, fetch: net.fetch, clock: systemClock }),
      connection: sentryConnection,
      projects: sentryProjects,
      diagnoses: sentryDiagnoses,
      clock: systemClock,
      logger,
    });
    sentryDetection = sentryErrorDetection;
    /** Sentry 폴링을 마지막으로 시작한 토큰. 같은 토큰으로 거듭 시작하지 않으려고 둔다. */
    let sentryDetectionToken: string | null = null;
    /**
     * 감지를 시작했고 쓸 수 있는 토큰이 있으면 Sentry 폴링을 시작한다. [감지 시작] 직후, 앱 시작 때 저장된 토큰을 읽은 뒤,
     * 새 토큰을 확인했을 때("토큰 확인 필요"가 풀렸을 때) 바로 조회하며 시작한다. 쓸 토큰이 없으면 폴링을 멈춘다.
     */
    const syncSentryDetection = () => {
      /** 지금 쓰는 토큰. "토큰 확인 필요"가 있으면 쓰지 않는다. */
      const token = sentryConnection.state().problem === null ? sentryConnection.token() : null;
      if (!onboarding.state().detectionStarted || token === null) {
        sentryDetectionToken = null;
        sentryErrorDetection.stop();
        return;
      }
      if (token === sentryDetectionToken) return;
      sentryDetectionToken = token;
      void sentryErrorDetection.start();
    };
    onboarding.onChange(syncSentryDetection);
    sentryConnection.onChange(syncSentryDetection);
    // 잠자기에서 깨어나면 밀린 멘션을 바로 조회하고, 잠든 동안 멈춘 하루 타이머 대신 처리됨 목록도 정리한다.
    // 앱 내 업데이트는 마지막 확인이 4시간보다 오래됐을 때만 바로 확인한다.
    powerMonitor.on('resume', () => {
      void mentionDetection.checkNow();
      void sentryErrorDetection.checkNow();
      retention?.cleanUpNow();
      repoWait?.checkNow();
      sentryRepoWait?.checkNow();
      void inAppUpdate?.checkIfDue();
    });

    /** 만든 트레이. 전역 문제를 따라 표시를 바꿀 때 `null` 검사를 하지 않으려고 지역 상수로 잡는다. */
    const appTray = new AppTray({
      togglePopover: () => appWindows.togglePopover(),
      openPopover: () => appWindows.openPopover(),
      openSettings: (section) => appWindows.openSettings(section),
      checkNow: () => {
        void mentionDetection.checkNow();
        void sentryErrorDetection.checkNow();
      },
      quit: () => app.quit(),
    });
    tray = appTray;
    /** 전역 문제, 감지 시작 여부, 묶음 상태(검토 대기 수, 실패·게시 실패, 생성 중·진단 중)에 맞춰 트레이 표시를 바꾼다. */
    const refreshTray = () =>
      appTray.show(
        trayView(globalProblems.current(), {
          setupNeeded: !onboarding.state().detectionStarted,
          reviewCount: mentionBundles.reviewCount() + sentryDiagnoses.reviewCount(),
          hasFailure: mentionBundles.hasFailure() || sentryDiagnoses.hasFailure(),
          generating: mentionBundles.idsWithStatus('generating').length > 0,
          diagnosing: sentryDiagnoses.generatingIds().length > 0,
        }),
      );
    refreshTray();
    globalProblems.onChange(refreshTray);
    onboarding.onChange(refreshTray);
    mentionBundles.onChange(refreshTray);
    sentryDiagnoses.onChange(refreshTray);
    // 감지를 시작하기 전이면 첫 실행처럼 필수 설정 전 작은 창을 트레이 옆에 띄운다. 메뉴 막대 앱이라 창이 없으면 앱을 놓친다.
    // 앱이 앞에 오지 않은 채 열면 작은 창이 포커스를 잃어 바로 닫히므로, 사용자가 직접 켠 이 경우에는 앞으로 가져온다.
    if (!onboarding.state().detectionStarted) {
      if (process.platform === 'darwin') app.focus({ steal: true });
      appWindows.openPopover();
    }

    // 저장된 키는 트레이를 띄운 뒤에 읽는다. 업데이트 뒤에는 키체인 재허용을 묻고 답할 때까지 끝나지 않기 때문이다.
    // 키를 읽으면 감지를 시작한 앱은 바로 알림을 조회한다. 참여 Flow 프로젝트 목록도 받아 초안을 내보낼 때 이름을 알 수 있게 한다.
    // 초안 대기열도 키를 읽은 뒤에 시작한다. 키를 읽었다는 알림은 따로 없고, 읽기 전에는 맥락을 조회할 수 없기 때문이다.
    // 키를 읽지 못했으면 "키 확인 필요"가 풀릴 때까지 대기열은 멈춰 있다.
    // 응답을 받지 못하고 꺼진 게시도 키를 읽은 뒤에 그 자리를 조회해 올라갔는지 확인한다.
    flowAccount
      .checkStoredKey()
      .then(() => {
        syncDetection();
        void repoMappings.loadProjectsAtStart();
      })
      .catch((error: unknown) => logger.error('flow-account.stored-key-check-failed', errorFields(error)))
      .finally(() => {
        void draftQueue.start();
        bundlePosting.recoverAfterRestart();
      });
    // 저장된 Sentry 토큰도 트레이를 띄운 뒤에 읽는다. 키체인 재허용 때문에 끝나지 않을 수 있어 시작을 막지 않는다. 실패는 상태로 남기고 던지지 않는다.
    // 토큰을 읽으면 감지를 시작한 앱은 바로 Sentry를 조회한다.
    void sentryConnection
      .checkStoredToken()
      .then(syncSentryDetection)
      .catch((error: unknown) => logger.error('sentry-connection.stored-token-check-failed', errorFields(error)));
    // 앱을 시작할 때 후보 에이전트의 연결을 확인한다(작동 확인 포함). 쓸 에이전트가 없으면 전역 문제가 트레이에 뜬다. 실패도 상태로 남기고 던지지 않는다.
    void agentConnections.checkAll();
    // 켜고 1분 뒤 처음 확인하고, 그 뒤 4시간마다 확인한다.
    inAppUpdate?.start();
    // 여기까지 왔으면 이 버전이 정상으로 뜬 것이다. 마이그레이션 전 사본은 그때부터 7일 뒤 지운다.
    migrationBackups = new MigrationBackups({ dataDir: dataFolderPath(), clock: systemClock, logger });
    void migrationBackups.start();
  });
}

/**
 * 앱을 끝내기 전 정리. 확인 창은 띄우지 않는다.
 * 폴링과 정리 예약을 멈추고, 에이전트 실행을 끊어 프로세스 트리를 끝내며(그 실행은 "앱 종료로 중단"으로 남고 대기열은 다시 켤 때 그 순서로 돈다),
 * 게시 요청이 진행 중이면 응답을 최대 5초 기다린다. 마지막으로 편집기 내용 같은 묶음 저장이 끝나기를 기다려 state.db를 닫을 수 있게 한다.
 */
async function prepareQuit(): Promise<void> {
  tray?.destroy();
  // state.db를 닫은 뒤에 예약된 조회가 돌지 않게 폴링을 먼저 멈춘다.
  detection?.stop();
  sentryDetection?.stop();
  retention?.stop();
  repoWait?.stop();
  sentryRepoWait?.stop();
  appUpdate?.stop();
  migrationBackups?.stop();
  try {
    // 에이전트 CLI는 새 프로세스 그룹으로 띄워 앱과 함께 끝나지 않으므로 실행을 끊어 프로세스 트리를 끝낸다.
    // 카운트다운 중이던 게시는 보내지 않고 게시 중으로 남아, 다시 켤 때 준비됨으로 돌아간다.
    await Promise.all([drafts?.stop(), posting?.stop()]);
    await bundles?.whenIdle();
  } catch (error) {
    logger.error('app.quit-cleanup-failed', errorFields(error));
  }
}

/** 토큰을 연결했고 "토큰 확인 필요"가 없어 Sentry를 쓸 수 있는지 본다. */
function isSentryUsable({ connected, problem }: SentryConnectionState): boolean {
  return connected && problem === null;
}

/** 계정 기록을 오가는 일. 연결을 마치기 전에 불리면 앱의 순서가 틀린 것이라 던진다. */
function requireRecords(records: FlowAccountRecords | null): FlowAccountRecords {
  if (!records) throw new Error('계정 기록을 아직 연결하지 않았습니다.');
  return records;
}

/** 구독을 끊는 함수 여럿을 한 번에 부르는 함수 하나로 묶는다. */
function unsubscribeAll(unsubscribes: readonly (() => void)[]): () => void {
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/**
 * 앱이 스스로 바꿀 수 없는 위치인지 본다. Windows는 사용자별 설치라 늘 바꿀 수 있다.
 * macOS 실행 파일이 앱 번들 안에 있지 않으면 위치를 알 수 없으므로 던진다(앱 내 업데이트는 받지 않는다).
 */
async function checkAppLocation(): Promise<BlockedLocationReason | null> {
  if (process.platform !== 'darwin') return null;
  /** 실행 중인 앱 번들. */
  const bundlePath = macBundlePathOf(process.execPath);
  if (!bundlePath) throw new Error('실행 파일이 앱 번들 안에 있지 않습니다.');
  return checkInstallLocation(bundlePath);
}

/** JSON 파일을 읽는다. 파일이 없으면 `null`이다. 깨진 JSON은 던진다(오류 메시지에 파일 조각이 들 수 있어 부르는 쪽이 원문을 남기지 않는다). */
async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 사용자의 로그인 셸. Finder에서 켠 앱도 `$SHELL`을 받지만, 없으면 계정 정보의 셸을 쓴다. */
function loginShellPath(): string {
  if (process.env.SHELL) return process.env.SHELL;
  try {
    return userInfo().shell ?? '/bin/zsh';
  } catch {
    return '/bin/zsh';
  }
}

/** 전역 문제와 앱 상태(감지 시작 여부, 묶음 상태)에 맞춘 트레이 표시. */
function trayView(current: ActiveGlobalProblem | null, state: Omit<TrayIndicatorInput, 'hasGlobalProblem'>): TrayView {
  return {
    indicator: trayIndicator({ hasGlobalProblem: current !== null, ...state }),
    problem: current && problemText(current.problem),
    canCheckNow: !state.setupNeeded,
  };
}

/**
 * OS 로그인 항목에 이 앱을 등록하거나 뺀다.
 * 소스 실행은 Electron 실행 파일이 등록되므로 바꾸지 않고 로그만 남긴다. 설정에는 그대로 저장한다.
 */
function applyLoginItem(enabled: boolean): void {
  if (!app.isPackaged) {
    logger.info('launch-at-login.skipped-in-dev', { enabled });
    return;
  }
  app.setLoginItemSettings({ openAtLogin: enabled });
}

/** 작은 창 띠와 같은 전역 문제 문구. 트레이 메뉴와 OS 알림에 쓴다. */
function problemText(problem: GlobalProblem): GlobalProblemText {
  return globalProblemText(globalProblemSnapshot(problem), appPlatform());
}

/** 시작할 때 버전과 폴더 위치를 로그에 남긴다. macOS는 업데이트 설치 기록(ShipIt 로그) 위치도 남긴다. */
function logStartup(): void {
  logger.info('app.started', {
    appName: app.name,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    dataDir: dataFolderPath(),
    logsDir: logsFolderPath(),
    shipItLogDir: process.platform === 'darwin' ? join(app.getPath('home'), 'Library', 'Caches', `${APP_ID}.ShipIt`) : null,
  });
}

/**
 * 데이터 폴더를 연다. 더 새 버전의 데이터이거나 열 수 없으면 안내 창을 띄우고 앱을 끝낸다.
 * 어느 경우에도 데이터는 지우지 않는다.
 */
async function openDataOrQuit(): Promise<AppData | null> {
  try {
    /** 데이터 폴더를 연 결과. */
    // 키는 safeStorage의 비동기 API로만 암호화한다. 푸는 열쇠는 macOS 키체인 항목(앱 이름 + " Safe Storage")이나 Windows DPAPI에 있다.
    const result = await openAppData({ dataDir: dataFolderPath(), appVersion: app.getVersion(), logger, encryption: safeStorage });
    if (result.kind === 'ready') return result;
    await showStartupProblem(result.message);
  } catch (error) {
    await showStartupProblem(
      '데이터를 열 수 없어 Stardraft를 시작하지 못했습니다.',
      `앱을 다시 열어 보세요. 계속되면 아래 로그 폴더의 파일을 보내 주세요.\n\n데이터 폴더: ${dataFolderPath()}\n로그 폴더: ${logsFolderPath()}\n\n${errorFields(error).errorMessage ?? ''}`,
    );
  }
  app.quit();
  return null;
}

/** 시작을 막는 문제를 창으로 알린다. 메뉴 막대 앱이라 창이 다른 앱 뒤에 숨지 않게 앞으로 가져온다. */
async function showStartupProblem(message: string, detail?: string): Promise<void> {
  app.focus({ steal: true });
  await dialog.showMessageBox({
    type: 'warning',
    title: app.name,
    message,
    ...(detail ? { detail } : {}),
    buttons: ['종료'],
    noLink: true,
  });
}

/**
 * 앱 메뉴를 정한다. 기본 메뉴의 새로고침·개발자 도구 단축키를 없앤다.
 * macOS는 입력 칸의 복사·붙여넣기 단축키가 메뉴를 거치므로 편집 메뉴를 남기고, 글자를 키울 수 있게 확대 항목만 둔 보기 메뉴를 더한다.
 * Windows는 메뉴가 없으므로 확대 단축키를 창마다 직접 받는다.
 */
function applyApplicationMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    app.on('web-contents-created', (_event, contents) => handleZoomKeys(contents));
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      {
        label: '보기',
        submenu: [
          { role: 'resetZoom', label: '실제 크기' },
          { role: 'zoomIn', label: '확대' },
          // 미국식 자판은 +를 치려면 Shift가 필요해 Cmd+=로도 확대한다. 메뉴에는 보이지 않는다.
          { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false },
          { role: 'zoomOut', label: '축소' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

/** 브라우저 확대 단계 하나. Chromium의 Ctrl+= 한 번과 같다. */
const ZOOM_STEP = 0.5;
/** 확대 단계의 범위. 5단계는 약 250%다. */
const ZOOM_LEVEL_RANGE = { min: -3, max: 5 } as const;

/** Ctrl+= · Ctrl++ · Ctrl+- · Ctrl+0으로 창의 글자를 키우고 줄이고 되돌린다. 메뉴가 없는 Windows에서 쓴다. */
function handleZoomKeys(contents: WebContents): void {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
    if (input.key === '0') {
      contents.setZoomLevel(0);
      event.preventDefault();
      return;
    }
    /** 이번 키로 바꿀 확대 단계. 확대 키가 아니면 `null`. */
    const step = input.key === '=' || input.key === '+' ? ZOOM_STEP : input.key === '-' ? -ZOOM_STEP : null;
    if (step === null) return;
    contents.setZoomLevel(Math.min(Math.max(contents.getZoomLevel() + step, ZOOM_LEVEL_RANGE.min), ZOOM_LEVEL_RANGE.max));
    event.preventDefault();
  });
}
