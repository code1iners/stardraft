import { useEffect, useState } from 'react';
import type { AppSnapshot } from '../../shared/ipc';

/** main에서 받은 앱 상태 스냅숏. 받기 전에는 `null`이다. */
export function useSnapshot(): AppSnapshot | null {
  /** 받은 스냅숏. */
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);

  useEffect(function loadSnapshot() {
    /** 창이 닫힌 뒤에 도착한 응답을 버리기 위한 표시. */
    let active = true;
    void window.stardraft.getSnapshot().then((received) => {
      if (active) setSnapshot(received);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(function followStateChanges() {
    return window.stardraft.onEvent((event) => {
      // 스냅숏을 받기 전에 온 변경은 버린다. 곧 받을 스냅숏이 그 변경을 담고 있다.
      if (event.type === 'flow-account-changed') {
        setSnapshot((current) => current && { ...current, flowAccount: event.flowAccount });
      } else if (event.type === 'sentry-changed') {
        setSnapshot((current) => current && { ...current, sentry: event.sentry });
      } else if (event.type === 'sentry-projects-changed') {
        setSnapshot((current) => current && { ...current, sentryProjects: event.sentryProjects });
      } else if (event.type === 'reproduction-changed') {
        setSnapshot((current) => current && { ...current, reproduction: event.reproduction });
      } else if (event.type === 'global-problem-changed') {
        setSnapshot((current) => current && { ...current, globalProblem: event.globalProblem });
      } else if (event.type === 'agent-connections-changed') {
        setSnapshot((current) => current && { ...current, agentConnections: event.agentConnections });
      } else if (event.type === 'agent-preferences-changed') {
        setSnapshot((current) => current && { ...current, agentPreferences: event.agentPreferences });
      } else if (event.type === 'repo-mappings-changed') {
        setSnapshot((current) => current && { ...current, repoMappings: event.repoMappings });
      } else if (event.type === 'onboarding-changed') {
        setSnapshot((current) => current && { ...current, onboarding: event.onboarding });
      } else if (event.type === 'launch-at-login-changed') {
        setSnapshot((current) => current && { ...current, launchAtLogin: event.launchAtLogin });
      } else if (event.type === 'editor-changed') {
        setSnapshot((current) => current && { ...current, editor: event.editor });
      } else if (event.type === 'review-changed') {
        setSnapshot((current) => current && { ...current, review: event.review });
      } else if (event.type === 'manual-check-changed') {
        setSnapshot((current) => current && { ...current, manualCheck: event.manualCheck });
      } else if (event.type === 'draft-settings-changed') {
        setSnapshot((current) => current && { ...current, draftSettings: event.draftSettings });
      } else if (event.type === 'parallel-work-changed') {
        setSnapshot((current) => current && { ...current, parallelWork: event.parallelWork });
      } else if (event.type === 'report-folder-changed') {
        setSnapshot((current) => current && { ...current, reportFolder: event.reportFolder });
      } else if (event.type === 'draft-folder-changed') {
        setSnapshot((current) => current && { ...current, draftFolder: event.draftFolder });
      } else if (event.type === 'update-changed') {
        setSnapshot((current) => current && { ...current, update: event.update });
      }
    });
  }, []);

  useEffect(
    function applyPlatformToDocument() {
      if (snapshot) document.documentElement.dataset.platform = snapshot.platform;
    },
    [snapshot],
  );

  return snapshot;
}
