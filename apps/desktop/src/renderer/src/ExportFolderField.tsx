import type { ExportFolderSnapshot } from '../../shared/ipc';

/** 내보낼 폴더 항목에 넘기는 값. */
interface ExportFolderFieldProps {
  /** 항목 이름. */
  label: string;
  /** 이름 아래의 도움말. */
  help: string;
  /** 지금 내보낼 폴더. */
  folder: ExportFolderSnapshot;
  /** [바꾸기…]를 눌렀을 때 보낼 명령. */
  pickCommand: 'pick-report-folder' | 'pick-draft-folder';
  /** [폴더 열기]를 눌렀을 때 보낼 명령. */
  openCommand: 'open-report-folder' | 'open-draft-folder';
}

/** 설정 칸의 내보낼 폴더 항목. 경로와 [바꾸기…]·[폴더 열기]를 보인다. */
export function ExportFolderField({ label, help, folder, pickCommand, openCommand }: ExportFolderFieldProps) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <p className="field-help muted">{help}</p>
      <div className="row">
        <code className="path-text" title={folder.path}>
          {folder.path}
        </code>
        {folder.isDefault && <span className="muted small">기본 폴더</span>}
        <button type="button" className="btn sm" onClick={() => void window.stardraft.send({ type: pickCommand })}>
          바꾸기…
        </button>
        <button type="button" className="btn sm" onClick={() => void window.stardraft.send({ type: openCommand })}>
          폴더 열기
        </button>
      </div>
    </div>
  );
}
