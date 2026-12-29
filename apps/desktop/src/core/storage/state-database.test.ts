import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BundledMention, MentionBundle, RepoCheck, UnsavedBundle } from '../bundles/mention-bundle';
import type { Draft, RunRecord } from '../drafts/draft';
import type { BundleContext } from '../flow/bundle-context';
import type { FlowEmployee } from '../ports/flow-api';
import { openStateDatabase, SqliteStateStore, STATE_MIGRATIONS, type StateDatabase } from './state-database';

/** 테스트마다 만드는 임시 폴더. */
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stardraft-state-'));
});

/** 테스트 안에서 연 DB. Windows는 열린 파일이 든 폴더를 지우지 못하므로 지우기 전에 모두 닫는다. */
const opened: StateDatabase[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** `openStateDatabase`로 열고, 테스트가 끝나면 닫히도록 적어 둔다. */
function openDb(...args: Parameters<typeof openStateDatabase>): StateDatabase {
  const db = openStateDatabase(...args);
  opened.push(db);
  return db;
}

/** 앞서 쓰던 가짜 계정. */
const OLD_ACCOUNT: FlowEmployee = { userId: 'old@example.test', name: '옛 사용자', division: '옛 팀', email: 'old@example.test' };
/** 새로 연결한 가짜 계정. */
const NEW_ACCOUNT: FlowEmployee = { userId: 'new@example.test', name: '새 사용자', division: '새 팀', email: 'new@example.test' };

/** 다른 계정으로 바꾼다. 떠나는 계정의 마지막으로 쓴 시각은 `now`다. */
function switchTo(store: SqliteStateStore, account: FlowEmployee, now = 10_000) {
  return store.switchAccount(account, { now, secretPatterns: ['**/.env'] });
}

// 포트를 거치지 않고 연결 설정만 보려고, 연 DB에 지울 행을 직접 만들어 검사한다.
// 한 줄짜리 값을 덮어쓰는 것만으로는 secure_delete를 꺼도 흔적이 남지 않아 구분되지 않는다.
describe('state.db 연결', () => {
  it('지운 행의 내용이 state.db 파일에 남지 않는다(secure_delete)', () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    db.exec('CREATE TABLE mentions (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
    /** 행 하나를 넣는 문장. */
    const insert = db.prepare('INSERT INTO mentions (body) VALUES (?)');
    for (let index = 0; index < 20; index += 1) insert.run(`가짜 본문 ${index} ${'x'.repeat(40)}`);
    insert.run(`지울 가짜 본문 ${'m'.repeat(40)}`);

    db.prepare('DELETE FROM mentions WHERE body LIKE ?').run('지울%');
    db.close();

    expect(readFileSync(path).includes(Buffer.from('지울 가짜 본문'))).toBe(false);
    expect(readFileSync(path).includes(Buffer.from('가짜 본문 19'))).toBe(true);
  });
});

describe('30일이 지난 계정 지우기', () => {
  it('마지막으로 쓴 지 30일이 지난 보관 계정은 기준점·최소 기록까지 기록 전체를 지우고, 지운 글은 state.db와 WAL 어디에도 남지 않는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles(
      [
        bundle([mention('101', { text: '옛 계정의 가짜 멘션 본문' })]),
        bundle([mention('102', { postId: '90000012' })], { postId: '90000012', status: 'completed', processedAt: 2_000 }),
      ],
      '102',
    );
    await store.archiveBundles([{ bundleId: 2, postId: '90000012', remarkId: '-1', mentions: [{ postId: '90000012', remarkId: '-1', replyId: '-1' }], status: 'completed', processedAt: 2_000, posted: null }]);
    await store.setAssignmentState({ accountId: OLD_ACCOUNT.userId, enabledAt: 1_000, baselineReady: true, baselineAlarmId: '7', initialPostIds: [], pending: [] });
    await store.setGenerationQueue([{ kind: 'flow', targetId: 1, priority: 'auto' }]);
    await switchTo(store, NEW_ACCOUNT, 10_000);

    // 30일이 되기 전에는 지우지 않는다.
    await expect(store.deleteAccountsUnusedBefore(10_000)).resolves.toBe(0);
    await expect(store.isStoredAccount(OLD_ACCOUNT.userId)).resolves.toBe(true);
    await expect(store.deleteAccountsUnusedBefore(10_001)).resolves.toBe(1);

    await expect(store.isStoredAccount(OLD_ACCOUNT.userId)).resolves.toBe(false);
    await expect(store.listStoredBundles()).resolves.toEqual([]);
    for (const table of ['mention_bundle', 'mention', 'minimal_record', 'minimal_record_mention', 'assignment_detection', 'detection', 'draft_queue']) {
      expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE account_id = ?`).get(OLD_ACCOUNT.userId)).toEqual({ count: 0 });
    }
    expect(db.prepare('SELECT app_version FROM app_meta').get()).toEqual({ app_version: '0.1.0' });
    /** 옛 계정의 글. */
    const oldBody = Buffer.from('옛 계정의 가짜 멘션 본문');
    expect(readFileSync(path).includes(oldBody)).toBe(false);
    expect(readFileSync(`${path}-wal`).includes(oldBody)).toBe(false);

    // 그 뒤에 돌아오면 처음 넣는 계정처럼 시작한다.
    await expect(switchTo(store, OLD_ACCOUNT, 20_000)).resolves.toEqual({ returning: false, secretPatternsWhenLeft: null });
    await expect(store.getBaselineAlarmId()).resolves.toBeNull();
    await expect(store.listBundles()).resolves.toEqual([]);
    await expect(store.listMinimalRecords()).resolves.toEqual([]);
    await expect(store.getAssignmentState()).resolves.toBeNull();
    await expect(store.getGenerationQueue()).resolves.toEqual([]);
    db.close();
  });

  it('움직이는 계정은 오래 써도 지우지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles([bundle([mention('101')])], '101');

    await expect(store.deleteAccountsUnusedBefore(Number.MAX_SAFE_INTEGER)).resolves.toBe(0);
    await expect(store.listBundles()).resolves.toHaveLength(1);
  });
});

describe('계정별 보관', () => {
  it('다른 계정으로 바꾸면 지금 계정의 기록은 보이지 않게 보관되고, 돌아오면 묶음·최소 기록·기준점·담당 업무 감지 상태가 그대로 돌아온다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    const [ready] = await store.saveDetectedBundles([bundle([mention('101')], { status: 'ready' })], '101');
    await store.setAssignmentState({ accountId: OLD_ACCOUNT.userId, enabledAt: 1_000, baselineReady: true, baselineAlarmId: '7', initialPostIds: [], pending: [] });

    await expect(switchTo(store, NEW_ACCOUNT)).resolves.toEqual({ returning: false, secretPatternsWhenLeft: null });
    await expect(store.getAccount()).resolves.toEqual(NEW_ACCOUNT);
    await expect(store.listBundles()).resolves.toEqual([]);
    await expect(store.getBaselineAlarmId()).resolves.toBeNull();
    await expect(store.getAssignmentState()).resolves.toBeNull();
    await expect(store.isStoredAccount(OLD_ACCOUNT.userId)).resolves.toBe(true);
    await expect(store.isStoredAccount(NEW_ACCOUNT.userId)).resolves.toBe(false);
    await store.setBaselineAlarmId('500');

    // 떠날 때의 비밀 파일 패턴을 함께 돌려준다. 사용자 ID는 대소문자를 가리지 않는다.
    await expect(switchTo(store, { ...OLD_ACCOUNT, userId: 'OLD@example.test', division: '바뀐 팀' })).resolves.toEqual({ returning: true, secretPatternsWhenLeft: ['**/.env'] });
    await expect(store.getAccount()).resolves.toEqual({ ...OLD_ACCOUNT, division: '바뀐 팀' });
    await expect(store.listBundles()).resolves.toMatchObject([{ id: ready!.id, status: 'ready' }]);
    await expect(store.getBaselineAlarmId()).resolves.toBe('101');
    await expect(store.getAssignmentState()).resolves.toMatchObject({ accountId: OLD_ACCOUNT.userId, baselineAlarmId: '7' });
    await expect(store.listStoredBundles()).resolves.toEqual([]);
    await switchTo(store, NEW_ACCOUNT);
    await expect(store.getBaselineAlarmId()).resolves.toBe('500');
  });

  it('두 계정에 같은 멘션 위치와 업무 ID가 있어도 "이미 본 것"과 유일성은 계정 안에서만 걸린다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    /** 같은 업무 ID의 담당 업무. */
    const assignment = { taskId: 'same-task', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100' };
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles([bundle([mention('101')])], '101');
    await store.saveDetectedBundles([bundle([mention('102', { postId: '90000012' })], { postId: '90000012', status: 'completed', processedAt: 2_000 })], '102');
    await store.archiveBundles([{ bundleId: 2, postId: '90000012', remarkId: '-1', mentions: [{ postId: '90000012', remarkId: '-1', replyId: '-1' }], status: 'completed', processedAt: 2_000, posted: null }]);
    expect(await store.addAssignmentBundle(bundle([], { postId: '90000013', assignment }), OLD_ACCOUNT.userId)).not.toBeNull();

    await switchTo(store, NEW_ACCOUNT);
    await expect(store.hasMentionLocation(mention('101'))).resolves.toBe(false);
    await expect(store.hasMentionLocation({ postId: '90000012', remarkId: '-1', replyId: '-1' })).resolves.toBe(false);
    // 다른 회사의 같은 ID도 저장된다.
    const [mine] = await store.saveDetectedBundles([bundle([mention('101', { text: '새 회사의 글' })])], '101');
    expect(await store.addAssignmentBundle(bundle([], { postId: '90000013', assignment }), NEW_ACCOUNT.userId)).not.toBeNull();
    await store.addManualBundle(bundle([mention('102', { postId: '90000012' })], { postId: '90000012' }), []);
    await expect(store.listBundles()).resolves.toHaveLength(3);
    await expect(store.hasMentionLocation(mention('101'))).resolves.toBe(true);

    await switchTo(store, OLD_ACCOUNT);
    /** 돌아온 계정의 묶음. */
    const oldBundles = await store.listBundles();
    expect(oldBundles.map((item) => item.mentions.map((m) => m.text))).toEqual([['@[테스트 사용자](me@example.test) 가짜 질문'], []]);
    expect(oldBundles.some((item) => item.id === mine!.id)).toBe(false);
    await expect(store.listMinimalRecords()).resolves.toMatchObject([{ bundleId: 2 }]);
    expect(await store.addAssignmentBundle(bundle([], { postId: '90000013', assignment }), OLD_ACCOUNT.userId)).toBeNull();
    // 보관 중인 계정의 묶음은 움직이는 계정의 저장으로 바꿀 수 없다.
    await expect(store.saveBundle({ ...(mine as MentionBundle), status: 'completed' })).rejects.toThrow();
  });

  it('대기열의 Flow 줄은 계정에 매여 보관되고, 다른 종류의 줄은 계정과 상관없이 남는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.setGenerationQueue([
      { kind: 'flow', targetId: 1, priority: 'resume' },
      { kind: 'diagnosis', targetId: 9, priority: 'auto' },
      { kind: 'flow', targetId: 2, priority: 'auto' },
    ]);

    await switchTo(store, NEW_ACCOUNT);
    await expect(store.getGenerationQueue()).resolves.toEqual([{ kind: 'diagnosis', targetId: 9, priority: 'auto' }]);
    await store.setGenerationQueue([
      { kind: 'diagnosis', targetId: 9, priority: 'auto' },
      { kind: 'flow', targetId: 5, priority: 'user' },
    ]);

    await switchTo(store, OLD_ACCOUNT);
    await expect(store.getGenerationQueue()).resolves.toEqual([
      { kind: 'flow', targetId: 1, priority: 'resume' },
      { kind: 'diagnosis', targetId: 9, priority: 'auto' },
      { kind: 'flow', targetId: 2, priority: 'auto' },
    ]);
  });

  it('보관 중인 계정의 처리한 묶음도 최소 기록으로 바꿀 수 있고, 최소 기록은 그 계정에 남는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    const [completed] = await store.saveDetectedBundles([bundle([mention('101')], { status: 'completed', processedAt: 2_000 })], '101');
    await switchTo(store, NEW_ACCOUNT);

    await expect(store.listStoredBundles()).resolves.toMatchObject([{ id: completed!.id, status: 'completed' }]);
    await store.archiveBundles([{ bundleId: completed!.id, postId: '90000011', remarkId: '-1', mentions: [{ postId: '90000011', remarkId: '-1', replyId: '-1' }], status: 'completed', processedAt: 2_000, posted: null }]);
    await expect(store.listStoredBundles()).resolves.toEqual([]);
    await expect(store.listMinimalRecords()).resolves.toEqual([]);

    await switchTo(store, OLD_ACCOUNT);
    await expect(store.listMinimalRecords()).resolves.toMatchObject([{ bundleId: completed!.id }]);
    await expect(store.hasMentionLocation(mention('101'))).resolves.toBe(true);
  });

  it('계정을 넣기 전에 쌓인 기록은 처음 넣는 계정이 이어받는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles([bundle([mention('101')])], '101');

    await store.setAccount(OLD_ACCOUNT);
    await switchTo(store, NEW_ACCOUNT);
    await expect(store.listBundles()).resolves.toEqual([]);
    await switchTo(store, OLD_ACCOUNT);
    await expect(store.listBundles()).resolves.toHaveLength(1);
    await expect(store.getBaselineAlarmId()).resolves.toBe('101');
  });

  it('형식 23에서 올리면 계정 표는 계정마다 한 줄이 되고, 기준점·담당 업무·묶음·최소 기록·대기열의 Flow 줄은 모두 그때 계정의 것으로 채워진다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 23으로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 23), '0.1.10');
    // 지금 저장 코드는 뒤 형식의 열까지 쓰므로, 형식 23의 줄은 직접 넣는다.
    old.exec(`
      INSERT INTO account (id, user_id, name, division, email) VALUES (1, 'old@example.test', '옛 사용자', '옛 팀', 'old@example.test');
      INSERT INTO detection (id, baseline_alarm_id) VALUES (1, '301');
      INSERT INTO assignment_detection (id, state) VALUES (1, '{"accountId":"old@example.test","enabledAt":1000,"baselineReady":true,"baselineAlarmId":"7","initialPostIds":[],"pending":[]}');
      INSERT INTO mention_bundle (id, post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
        VALUES (1, '90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL);
      INSERT INTO mention (post_id, remark_id, reply_id, bundle_id, project_id, alarm_id, sender_id, sender_name, registered_date_time, detected_at, text, answered)
        VALUES ('90000011', '-1', '-1', 1, '900001', '301', 'sender@example.test', '보낸 사람', '20261020085900', 1000, '가짜 질문', 0);
      INSERT INTO assignment_record (project_id, task_id, bundle_id) VALUES ('900001', 'old-task', 1);
      INSERT INTO minimal_record (bundle_id, post_id, remark_id, status, processed_at, posted_id) VALUES (0, '90000010', '-1', 'ignored', 500, NULL);
      INSERT INTO minimal_record_mention (post_id, remark_id, reply_id, bundle_id) VALUES ('90000010', '-1', '-1', 0);
      INSERT INTO draft_queue (position, kind, target_id, priority) VALUES (0, 'flow', 1, 'resume');
    `);
    old.close();

    /** 마지막 형식으로 올린 DB. */
    const db = openDb(path, STATE_MIGRATIONS, '0.1.11');
    const store = new SqliteStateStore(db);
    await expect(store.getAccount()).resolves.toEqual(OLD_ACCOUNT);
    await expect(store.getBaselineAlarmId()).resolves.toBe('301');
    await expect(store.getAssignmentState()).resolves.toMatchObject({ baselineAlarmId: '7' });
    await expect(store.listBundles()).resolves.toMatchObject([{ id: 1, status: 'ready', mentions: [{ alarmId: '301', text: '가짜 질문' }] }]);
    await expect(store.listMinimalRecords()).resolves.toMatchObject([{ bundleId: 0, mentions: [{ postId: '90000010' }] }]);
    await expect(store.getGenerationQueue()).resolves.toEqual([{ kind: 'flow', targetId: 1, priority: 'resume' }]);

    // 모두 옛 계정의 것이라 다른 계정으로 바꾸면 보이지 않고, 돌아오면 그대로 있다.
    await switchTo(store, NEW_ACCOUNT);
    await expect(store.listBundles()).resolves.toEqual([]);
    await expect(store.listMinimalRecords()).resolves.toEqual([]);
    await expect(store.getGenerationQueue()).resolves.toEqual([]);
    await expect(store.hasMentionLocation({ postId: '90000010', remarkId: '-1', replyId: '-1' })).resolves.toBe(false);
    expect(await store.addAssignmentBundle(bundle([], { assignment: { taskId: 'old-task', authorId: 'a@example.test', authorName: '작성자', assignedAt: '20261020090100' } }), NEW_ACCOUNT.userId)).not.toBeNull();
    await switchTo(store, OLD_ACCOUNT);
    await expect(store.listBundles()).resolves.toMatchObject([{ id: 1 }]);
    await expect(store.getGenerationQueue()).resolves.toEqual([{ kind: 'flow', targetId: 1, priority: 'resume' }]);
    expect(await store.addAssignmentBundle(bundle([], { assignment: { taskId: 'old-task', authorId: 'a@example.test', authorName: '작성자', assignedAt: '20261020090100' } }), OLD_ACCOUNT.userId)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS count FROM account').get()).toEqual({ count: 2 });
    db.close();
  });

  it('형식 23에서 올릴 때 계정을 넣은 적 없는 설치본은 채울 줄이 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    openDb(path, STATE_MIGRATIONS.slice(0, 23), '0.1.10').close();

    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.11'));
    await expect(store.getAccount()).resolves.toBeNull();
    await expect(store.listBundles()).resolves.toEqual([]);
    await expect(store.getBaselineAlarmId()).resolves.toBeNull();
  });
});

/** 가짜 멘션. 실제 사람이나 글이 아니다. */
function mention(alarmId: string, overrides: Partial<BundledMention> = {}): BundledMention {
  return {
    postId: '90000011',
    remarkId: '-1',
    replyId: '-1',
    projectId: '900001',
    alarmId,
    senderId: 'sender@example.test',
    senderName: '보낸 사람',
    registeredDateTime: '20261020085900',
    detectedAt: 1_000,
    text: '@[테스트 사용자](me@example.test) 가짜 질문',
    answered: false,
    gone: false,
    goneExcluded: false,
    ...overrides,
  };
}

/** 가짜 멘션 묶음. 아직 저장하지 않아 ID가 없다. */
function bundle(mentions: BundledMention[], overrides: Partial<UnsavedBundle> = {}): UnsavedBundle {
  return {
    id: null,
    postId: mentions[0]?.postId ?? '90000011',
    remarkId: mentions[0]?.remarkId ?? '-1',
    projectId: '900001',
    status: 'repo-check-needed',
    postTitle: '가짜 게시물',
    connectUrl: 'https://fake.flow.test/post/90000011',
    mentions,
    answers: [],
    newMentionCount: 0,
    createdAt: 1_000,
    processedAt: null,
    context: null,
    watchedContext: null,
    repoCheck: null,
    userRepos: null,
    draft: null,
    editedText: null,
    removedRecipients: [],
    directives: [],
    fixedRequirement: null,
    regeneration: null,
    failure: null,
    runs: [],
    posting: null,
    quitDuringCountdown: false,
    manual: false,
    lastExport: null,
    ...overrides,
  };
}

describe('멘션 묶음', () => {
  it('새 묶음을 저장하면 ID를 받고 기준점을 옮기며, 다시 열어도 묶음·멘션·내 답이 그대로 읽힌다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);

    /** 저장한 묶음. */
    const saved = await store.saveDetectedBundles(
      [
        bundle([mention('102', { remarkId: '700', replyId: '801', registeredDateTime: '20261020085000' }), mention('101', { remarkId: '700' })], {
          status: 'already-answered',
          processedAt: 2_000,
          answers: [{ answerId: '802', registeredDateTime: '20261020085930', excluded: false }],
        }),
        bundle([mention('103', { postId: 'p2', answered: true })], { connectUrl: null, newMentionCount: 2 }),
      ],
      '103',
    );
    db.close();

    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    expect(saved.map((item) => item.id)).toEqual([1, 2]);
    expect(await reopened.getBaselineAlarmId()).toBe('103');
    expect(await reopened.listBundles()).toEqual([
      {
        ...bundle([mention('102', { remarkId: '700', replyId: '801', registeredDateTime: '20261020085000' }), mention('101', { remarkId: '700' })], {
          status: 'already-answered',
          processedAt: 2_000,
          answers: [{ answerId: '802', registeredDateTime: '20261020085930', excluded: false }],
        }),
        id: 1,
      },
      { ...bundle([mention('103', { postId: 'p2', answered: true })], { connectUrl: null, newMentionCount: 2 }), id: 2 },
    ]);
    expect(await reopened.hasMentionLocation({ postId: '90000011', remarkId: '700', replyId: '801' })).toBe(true);
    expect(await reopened.hasMentionLocation({ postId: '90000011', remarkId: '700', replyId: '802' })).toBe(false);
  });

  it('저장한 묶음을 다시 저장하면 상태·멘션·내 답을 그 값으로 맞춘다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    /** 처음 저장한 댓글 스레드 묶음. */
    const [first] = await store.saveDetectedBundles(
      [bundle([mention('101', { remarkId: '700' })], { answers: [{ answerId: '9', registeredDateTime: '20261020080000', excluded: false }] })],
      '101',
    );

    // 같은 묶음에 대댓글 멘션을 합친다.
    /** 합친 묶음. */
    const [merged] = await store.saveDetectedBundles(
      [{ ...first!, newMentionCount: 1, mentions: [...first!.mentions, mention('102', { remarkId: '700', replyId: '801', registeredDateTime: '20261020090000' })] }],
      '102',
    );
    // 완료하면서 내 답을 빼기로 기록한다.
    await store.saveBundle({ ...merged!, status: 'completed', processedAt: 3_000, answers: [{ answerId: '9', registeredDateTime: '20261020080000', excluded: true }] });

    expect(merged?.id).toBe(first?.id);
    expect(await store.listBundles()).toEqual([
      {
        ...merged!,
        status: 'completed',
        processedAt: 3_000,
        newMentionCount: 1,
        answers: [{ answerId: '9', registeredDateTime: '20261020080000', excluded: true }],
      },
    ]);
    expect((await store.listBundles())[0]?.mentions.map((item) => item.alarmId)).toEqual(['101', '102']);
  });

  it('다른 묶음에 이미 든 멘션 위치를 저장하면 실패하고, 묶음과 기준점을 바꾸지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles([bundle([mention('101')])], '101');

    await expect(store.saveDetectedBundles([bundle([mention('105', { senderName: '다른 이름' })]), bundle([mention('106', { postId: 'p2' })])], '106')).rejects.toThrow();

    expect((await store.listBundles()).map((item) => [item.id, item.mentions.map((each) => each.alarmId)])).toEqual([[1, ['101']]]);
    expect(await store.getBaselineAlarmId()).toBe('101');
  });

  it('묶음 ID는 계정을 바꿔도 겹치지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles([bundle([mention('101')])], '101');

    await switchTo(store, NEW_ACCOUNT);
    /** 새 계정에서 처음 저장한 묶음. */
    const [next] = await store.saveDetectedBundles([bundle([mention('201')])], '201');

    expect(next?.id).toBe(2);
  });

  it('다른 계정으로 바꾸면 묶음과 멘션, 기준점이 보이지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles([bundle([mention('101')], { answers: [{ answerId: '9', registeredDateTime: '20261020080000', excluded: true }] })], '101');

    await switchTo(store, NEW_ACCOUNT);

    expect(await store.listBundles()).toEqual([]);
    expect(await store.hasMentionLocation(mention('101'))).toBe(false);
    expect(await store.getBaselineAlarmId()).toBeNull();
  });

  it('형식 3에서 올리면 이미 감지한 멘션은 자리마다 저장소 확인 필요 묶음이 되고, 가장 이른 멘션 순으로 ID를 받는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 3으로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 3), '0.0.9');
    /** 형식 3의 멘션 한 줄을 넣는 문장. */
    const insert = old.prepare(
      `INSERT INTO mention (post_id, remark_id, reply_id, project_id, alarm_id, sender_id, sender_name, registered_date_time, detected_at)
       VALUES (?, ?, ?, '900001', ?, 'sender@example.test', '보낸 사람', ?, 1000)`,
    );
    insert.run('90000011', '700', '-1', '101', '20261020085000');
    insert.run('90000011', '700', '801', '102', '20261020085100');
    insert.run('90000011', '-1', '-1', '103', '20261020085200');
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect(
      (await store.listBundles()).map((item) => [item.postId, item.remarkId, item.status, item.mentions.map((each) => [each.alarmId, each.text, each.answered])]),
    ).toEqual([
      ['90000011', '700', 'repo-check-needed', [['101', '', false], ['102', '', false]]],
      ['90000011', '-1', 'repo-check-needed', [['103', '', false]]],
    ]);
  });

  it('묶음에 저장한 맥락(비교 기준)을 다시 열어도 그대로 읽고, 다시 저장하면 새 맥락으로 바꾼다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);
    /** 처음 조회한 맥락. */
    const context: BundleContext = {
      fetchedAt: 2_000,
      post: { title: '가짜 게시물', authorId: 'sender@example.test', authorName: '보낸 사람', registeredDateTime: '20261020085000', contents: '본문', attachments: ['설계서.pdf'], mention: false },
      targetThread: {
        id: '700',
        authorId: 'sender@example.test',
        authorName: '보낸 사람',
        registeredDateTime: '20261020085900',
        contents: '@[테스트 사용자](me@example.test) 가짜 질문',
        attachments: [],
        mention: true,
        replies: [{ id: '801', authorId: 'colleague@example.test', authorName: '동료', registeredDateTime: '20261020090000', contents: '대댓글', attachments: [], mention: false }],
      },
      otherComments: [],
    };
    /** 저장한 묶음. */
    const [saved] = await store.saveDetectedBundles([bundle([mention('101', { remarkId: '700' })], { context })], '101');
    db.close();

    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    expect((await reopened.listBundles())[0]?.context).toEqual(context);

    /** 새로 조회한 맥락. */
    const refreshed: BundleContext = { ...context, fetchedAt: 3_000, targetThread: { ...context.targetThread!, replies: [] } };
    await reopened.saveBundle({ ...saved!, context: refreshed });
    expect((await reopened.listBundles())[0]?.context).toEqual(refreshed);
  });

  it('형식 4에서 올리면 이미 있던 묶음은 맥락 없이 그대로 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 4로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 4), '0.0.9');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'repo-check-needed', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map((item) => [item.postTitle, item.context])).toEqual([['가짜 게시물', null]]);
  });

  it('초안 실행의 결과(초안과 자동 선택의 내력, 실패 사유와 실패한 실행, 저장소 확인 필요 사유, 실행 기록)를 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    /** 저장할 초안. */
    const draft: Draft = {
      requirement: { text: '실제 서비스에서 재시도를 몇 번 하는지 알고 싶다.', summary: '재시도 횟수' },
      paragraphs: [{ sentences: [{ text: '다섯 번까지 다시 시도합니다.', evidence: [1] }] }],
      evidence: [{ id: 1, explanation: '운영 설정에서 횟수를 5로 정합니다.', repository: '/fake/repo-a', path: 'config.yml', startLine: 88, endLine: 88, located: false }],
      repositories: ['/fake/repo-a', '/fake/repo-b'],
      autoSelection: { kind: 'chosen', reason: '재시도 설정을 묻고 있어 서버 저장소를 골랐습니다.' },
      createdAt: 2_000,
    };
    /** 자동 선택 때 저장한 옛 사유. 지금 타입에는 없고 읽을 때 저장소 매핑 필요로 본다. */
    const legacyUnsure = {
      kind: 'unsure',
      reason: '어느 저장소인지 알 수 없습니다.',
      candidates: [
        { name: 'team/api', path: '/fake/work/team/api' },
        { name: 'team/web', path: '/fake/work/team/web' },
      ],
      picked: ['/fake/work/team/web'],
    } as unknown as RepoCheck;
    /** 저장할 실행 기록. */
    const run: RunRecord = {
      kind: 'draft',
      agent: 'claude-code',
      cliVersion: '2.1.305',
      model: 'sonnet',
      startedAt: 1_500,
      finishedAt: 2_000,
      result: 'succeeded',
      detail: null,
      lastStep: '파일 읽는 중: config.yml',
      fixes: [],
      omittedContextItems: 2,
      usage: { costUsd: 0.01, inputTokens: 100, outputTokens: 20 },
    };
    /** 저장한 묶음. */
    const [ready, failed] = await store.saveDetectedBundles(
      [
        bundle([mention('101', { remarkId: '700' })], { status: 'ready', draft, runs: [run] }),
        bundle([mention('102')], {
          status: 'failed',
          failure: { reason: 'timed-out', detail: null, lastStep: '검색 중: retry', runKind: 'selection' },
          runs: [{ ...run, kind: 'selection', result: 'timed-out', usage: null }],
        }),
        bundle([mention('103', { postId: '90000012' })], { repoCheck: { kind: 'missing-folders', paths: ['/fake/gone'] } }),
        bundle([mention('104', { postId: '90000013' })], { repoCheck: { kind: 'no-candidates' } as unknown as RepoCheck }),
        bundle([mention('105', { postId: '90000014' })], { repoCheck: legacyUnsure }),
      ],
      '105',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const reopened = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened.map(({ status, draft: saved, failure, repoCheck, runs }) => ({ status, draft: saved, failure, repoCheck, runs }))).toEqual([
      { status: 'ready', draft, failure: null, repoCheck: null, runs: [run] },
      {
        status: 'failed',
        draft: null,
        failure: { reason: 'timed-out', detail: null, lastStep: '검색 중: retry', runKind: 'selection' },
        repoCheck: null,
        runs: [{ ...run, kind: 'selection', result: 'timed-out', usage: null }],
      },
      { status: 'repo-check-needed', draft: null, failure: null, repoCheck: { kind: 'missing-folders', paths: ['/fake/gone'] }, runs: [] },
      // 옛 사유는 저장소 매핑 필요로 읽는다. 앱을 켤 때의 다시 판정이 맞는 상태로 옮긴다.
      { status: 'repo-check-needed', draft: null, failure: null, repoCheck: { kind: 'unmapped' }, runs: [] },
      { status: 'repo-check-needed', draft: null, failure: null, repoCheck: { kind: 'unmapped' }, runs: [] },
    ]);
    expect([ready?.id, failed?.id]).toEqual([1, 2]);
  });

  it('형식 5에서 올리면 이미 있던 묶음은 초안·실패 사유·실행 기록 없이 그대로 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 5로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 5), '0.0.9');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, context)
         VALUES ('90000011', '-1', '900001', 'repo-check-needed', '가짜 게시물', NULL, 0, 1000, NULL, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ status, draft, failure, repoCheck, runs }) => ({ status, draft, failure, repoCheck, runs }))).toEqual([
      { status: 'repo-check-needed', draft: null, failure: null, repoCheck: null, runs: [] },
    ]);
  });

  it('형식 6에서 올리면 이미 있던 초안의 근거는 순서 그대로 위치를 찾은 근거로 남는다(근거 위치 검증 전에 만든 초안)', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 6으로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 6), '0.0.9');
    /** 근거 위치 검증 전의 초안. 근거에 `located`가 없다. */
    const draft = {
      requirement: { text: '요구', summary: '요약' },
      paragraphs: [{ sentences: [{ text: '문장', evidence: [1, 2] }] }],
      evidence: [
        { id: 1, explanation: '첫 근거', repository: '/fake/repo-a', path: 'a.yml', startLine: 1, endLine: 1 },
        { id: 2, explanation: '둘째 근거', repository: '/fake/repo-a', path: 'b.yml', startLine: 2, endLine: 3 },
      ],
      repositories: ['/fake/repo-a'],
      createdAt: 2_000,
    };
    /** 묶음 하나를 넣는다. */
    const insert = old.prepare(
      `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, context, draft)
       VALUES (?, '-1', '900001', ?, '가짜 게시물', NULL, 0, 1000, NULL, NULL, ?)`,
    );
    insert.run('90000011', 'ready', JSON.stringify(draft));
    insert.run('90000012', 'repo-check-needed', null);
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map((bundle) => bundle.draft)).toEqual([
      { ...draft, evidence: draft.evidence.map((item) => ({ ...item, located: true })), autoSelection: null },
      null,
    ]);
  });

  it('형식 7에서 올리면 이미 있던 초안은 자동 선택의 내력 없이(저장소 매핑으로 만든 초안), 실패는 실패한 실행의 종류 없이 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 7로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 7), '0.0.9');
    /** 자동 선택 전의 초안. `autoSelection`이 없다. */
    const draft = {
      requirement: { text: '요구', summary: '요약' },
      paragraphs: [{ sentences: [{ text: '문장', evidence: [1] }] }],
      evidence: [{ id: 1, explanation: '근거', repository: '/fake/repo-a', path: 'a.yml', startLine: 1, endLine: 1, located: true }],
      repositories: ['/fake/repo-a'],
      createdAt: 2_000,
    };
    /** 자동 선택 전의 실패. `runKind`가 없다. */
    const failure = { reason: 'timed-out', detail: null, lastStep: '초안 쓰는 중' };
    /** 묶음 하나를 넣는다. */
    const insert = old.prepare(
      `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, context, draft, failure)
       VALUES (?, '-1', '900001', ?, '가짜 게시물', NULL, 0, 1000, NULL, NULL, ?, ?)`,
    );
    insert.run('90000011', 'ready', JSON.stringify(draft), null);
    insert.run('90000012', 'failed', null, JSON.stringify(failure));
    insert.run('90000013', 'repo-check-needed', null, null);
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ draft: saved, failure: failed }) => ({ draft: saved, failure: failed }))).toEqual([
      { draft: { ...draft, autoSelection: null }, failure: null },
      { draft: null, failure: { ...failure, runKind: null } },
      { draft: null, failure: null },
    ]);
  });

  it('저장소 선택 창에서 고른 구성을 다시 열어도 순서 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [bundle([mention('101')], { status: 'generating', userRepos: ['/fake/work/web', '/fake/work/api'] }), bundle([mention('102', { postId: '90000012' })])],
      '102',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const reopened = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened.map((item) => item.userRepos)).toEqual([['/fake/work/web', '/fake/work/api'], null]);
  });

  it('형식 8에서 올리면 이미 있던 묶음은 고른 구성 없이 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 8로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 8), '0.0.9');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'generating', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ status, userRepos }) => ({ status, userRepos }))).toEqual([{ status: 'generating', userRepos: null }]);
  });

  it('편집본과 받는 사람에서 뺀 사람을 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [
        bundle([mention('101')], { status: 'ready', editedText: '고친 초안\n\n둘째 문단', removedRecipients: ['other@example.test', 'third@example.test'] }),
        bundle([mention('102', { postId: '90000012' })]),
      ],
      '102',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const reopened = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened.map(({ editedText, removedRecipients }) => ({ editedText, removedRecipients }))).toEqual([
      { editedText: '고친 초안\n\n둘째 문단', removedRecipients: ['other@example.test', 'third@example.test'] },
      { editedText: null, removedRecipients: [] },
    ]);
  });

  it('형식 9에서 올리면 이미 있던 묶음은 편집본과 뺀 받는 사람 없이 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 9로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 9), '0.0.9');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ editedText, removedRecipients }) => ({ editedText, removedRecipients }))).toEqual([
      { editedText: null, removedRecipients: [] },
    ]);
  });
  it('덧붙인 지시, 고친 요구, 다시 만드는 중인 재생성을 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    /** 지시를 덧붙여 다시 만드는 중인 재생성. 직전 결과와 자동 선택으로 정한 저장소를 든다. */
    const regeneration = {
      path: 'directive' as const,
      previous: {
        requirement: { text: '재시도 횟수를 알고 싶다.', summary: '재시도 횟수' },
        paragraphs: [{ sentences: [{ text: '다섯 번까지 다시 시도합니다.', evidence: [1] }] }],
        evidence: [{ id: 1, explanation: '설정에서 횟수를 정합니다.', repository: '/fake/repo', path: 'a.yml', startLine: 1, endLine: 2, located: true }],
      },
      autoSelected: { repositories: ['/fake/repo'], autoSelection: { kind: 'chosen' as const, reason: '설정을 묻고 있습니다.' } },
    };
    await store.saveDetectedBundles(
      [
        bundle([mention('101')], { status: 'generating', directives: ['더 짧게', '존댓말로'], regeneration }),
        bundle([mention('102', { postId: '90000012' })], { status: 'ready', fixedRequirement: '운영 환경의 횟수만 알고 싶다.' }),
      ],
      '102',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const reopened = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened.map(({ directives, fixedRequirement, regeneration }) => ({ directives, fixedRequirement, regeneration }))).toEqual([
      { directives: ['더 짧게', '존댓말로'], fixedRequirement: null, regeneration },
      { directives: [], fixedRequirement: '운영 환경의 횟수만 알고 싶다.', regeneration: null },
    ]);
  });

  it('형식 10에서 올리면 이미 있던 묶음은 지시, 고친 요구, 재생성 없이 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 10으로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 10), '0.0.10');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ directives, fixedRequirement, regeneration }) => ({ directives, fixedRequirement, regeneration }))).toEqual([
      { directives: [], fixedRequirement: null, regeneration: null },
    ]);
  });

  it('게시 기록(보내기 전 기록, 올라간 글의 ID, 게시 실패의 사유)을 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [
        bundle([mention('101')], {
          status: 'posting',
          posting: { body: '@[보낸 사람](sender@example.test) 답\n\n둘째 문단', sentAt: 5_000, postedId: null, failure: null, answeredMentions: [] },
        }),
        bundle([mention('102', { postId: '90000012' })], {
          status: 'posted',
          processedAt: 6_000,
          posting: { body: '답', sentAt: 6_000, postedId: '950000001', failure: null, answeredMentions: [{ postId: '90000012', remarkId: '-1', replyId: '-1' }] },
        }),
        bundle([mention('103', { postId: '90000013' })], { status: 'ready' }),
        bundle([mention('104', { postId: '90000014' })], { status: 'post-failed', posting: { body: '답', sentAt: 7_000, postedId: null, failure: 'no-response', answeredMentions: [] } }),
      ],
      '104',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const reopened = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened.map(({ status, posting }) => ({ status, posting }))).toEqual([
      { status: 'posting', posting: { body: '@[보낸 사람](sender@example.test) 답\n\n둘째 문단', sentAt: 5_000, postedId: null, failure: null, answeredMentions: [] } },
      {
        status: 'posted',
        posting: { body: '답', sentAt: 6_000, postedId: '950000001', failure: null, answeredMentions: [{ postId: '90000012', remarkId: '-1', replyId: '-1' }] },
      },
      { status: 'ready', posting: null },
      { status: 'post-failed', posting: { body: '답', sentAt: 7_000, postedId: null, failure: 'no-response', answeredMentions: [] } },
    ]);
  });

  it('게시 실패의 사유와 답한 범위가 생기기 전에 적은 게시 기록은 사유 없이, 그 묶음의 멘션에 답한 것으로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 12로 만든 DB. 게시 기록에 사유와 답한 범위가 없다. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 12), '0.0.12');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, posting)
         VALUES ('90000011', '700', '900001', 'posted', '가짜 게시물', NULL, 0, 1000, 6000, '{"body":"답","sentAt":5000,"postedId":"950000001"}')`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO mention (post_id, remark_id, reply_id, bundle_id, project_id, alarm_id, sender_id, sender_name, registered_date_time, detected_at, text, answered)
         VALUES ('90000011', '700', '801', 1, '900001', '101', 'sender@example.test', '보낸 사람', '20261020085000', 1000, '', 0)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 연 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ posting }) => posting)).toEqual([
      { body: '답', sentAt: 5_000, postedId: '950000001', failure: null, answeredMentions: [{ postId: '90000011', remarkId: '700', replyId: '801' }] },
    ]);
  });

  it('형식 12에서 올리면 이미 있던 멘션은 사라진 적이 없고, 묶음은 변화 감시 내용이 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 12로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 12), '0.0.12');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO mention (post_id, remark_id, reply_id, bundle_id, project_id, alarm_id, sender_id, sender_name, registered_date_time, detected_at, text, answered)
         VALUES ('90000011', '-1', '-1', 1, '900001', '101', 'sender@example.test', '보낸 사람', '20261020085000', 1000, '', 0)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const [reopened] = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened?.watchedContext).toBeNull();
    expect(reopened?.mentions.map(({ answered, gone, goneExcluded }) => ({ answered, gone, goneExcluded }))).toEqual([
      { answered: false, gone: false, goneExcluded: false },
    ]);
  });

  it('사라진 멘션, 사라짐 판정에서 빼기로 기록한 멘션, 변화 감시 내용을 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    /** 변화 감시가 조회한 맥락. */
    const watchedContext = {
      fetchedAt: 9_000,
      post: { title: '가짜 게시물', authorId: '', authorName: '', registeredDateTime: '', contents: '본문', attachments: [], mention: true },
      targetThread: null,
      otherComments: [{ id: '710', authorId: '', authorName: '동료', registeredDateTime: '20261020090100', contents: '새 댓글', attachments: [], mention: false, replies: [] }],
    };
    await store.saveDetectedBundles(
      [
        bundle([mention('101', { gone: true }), mention('102', { replyId: '801', remarkId: '700', goneExcluded: true })], {
          remarkId: '700',
          status: 'source-gone',
          watchedContext,
        }),
      ],
      '102',
    );

    /** 다시 연 저장소에서 읽은 묶음. */
    const [reopened] = await new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0')).listBundles();

    expect(reopened?.status).toBe('source-gone');
    expect(reopened?.watchedContext).toEqual(watchedContext);
    expect(reopened?.mentions.map(({ alarmId, gone, goneExcluded }) => ({ alarmId, gone, goneExcluded }))).toEqual([
      { alarmId: '101', gone: true, goneExcluded: false },
      { alarmId: '102', gone: false, goneExcluded: true },
    ]);
  });

  it('형식 11에서 올리면 이미 있던 묶음은 게시 기록 없이 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 11로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 11), '0.0.11');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ status, posting }) => ({ status, posting }))).toEqual([{ status: 'ready', posting: null }]);
  });
});

describe('최소 기록', () => {
  /** 게시한 뒤 완료한 본문 묶음의 최소 기록. 올린 글은 본문 멘션과, 게시를 누를 때 조회한 내용에 있던 댓글 멘션에 답했다. */
  const POSTED_RECORD = {
    bundleId: 1,
    postId: '90000011',
    remarkId: '-1',
    mentions: [{ postId: '90000011', remarkId: '-1', replyId: '-1' }],
    status: 'completed' as const,
    processedAt: 6_000,
    posted: {
      postedId: '950000001',
      answeredMentions: [
        { postId: '90000011', remarkId: '-1', replyId: '-1' },
        { postId: '90000011', remarkId: '701', replyId: '-1' },
      ],
    },
  };

  it('묶음을 최소 기록으로 바꾸면 묶음·멘션·내 답은 지우고, 다시 열어도 최소 기록과 그 멘션 위치는 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [
        bundle([mention('101')], {
          status: 'completed',
          processedAt: 6_000,
          answers: [{ answerId: '950000001', registeredDateTime: '20261020090000', excluded: false }],
          posting: { body: '가짜 답', sentAt: 5_000, postedId: '950000001', failure: null, answeredMentions: POSTED_RECORD.posted.answeredMentions },
        }),
        bundle([mention('102', { postId: '90000012' })], { status: 'ready' }),
      ],
      '102',
    );

    await store.archiveBundles([POSTED_RECORD]);

    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    expect((await reopened.listBundles()).map(({ id, postId }) => ({ id, postId }))).toEqual([{ id: 2, postId: '90000012' }]);
    await expect(reopened.listMinimalRecords()).resolves.toEqual([POSTED_RECORD]);
    await expect(reopened.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(true);
    await expect(reopened.hasMentionLocation({ postId: '90000011', remarkId: '701', replyId: '-1' })).resolves.toBe(false);
  });

  it('최소 기록으로 바꾼 묶음의 Flow 원문·송신자 이름·초안·게시 본문은 state.db와 WAL 어디에도 남지 않는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);
    /** 지울 글. 파일에서 찾기 쉽게 길게 둔다. */
    const secret = (label: string) => `${label} ${'q'.repeat(40)}`;
    await store.saveDetectedBundles(
      [
        bundle([mention('101', { text: secret('가짜 원문'), senderName: secret('가짜 송신자') })], {
          status: 'completed',
          processedAt: 6_000,
          editedText: secret('가짜 편집본'),
          directives: [secret('가짜 지시')],
        }),
      ],
      '101',
    );

    await store.archiveBundles([{ ...POSTED_RECORD, status: 'completed', posted: null }]);

    for (const label of ['가짜 원문', '가짜 송신자', '가짜 편집본', '가짜 지시']) {
      expect(readFileSync(path).includes(Buffer.from(label))).toBe(false);
      expect(readFileSync(`${path}-wal`).includes(Buffer.from(label))).toBe(false);
    }
    db.close();
  });

  it('지운 묶음의 ID는 최소 기록으로 바꾼 뒤에도 다시 쓰지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles([bundle([mention('101')], { status: 'completed', processedAt: 6_000 })], '101');
    await store.archiveBundles([{ ...POSTED_RECORD, status: 'completed', posted: null }]);

    /** 새로 저장한 묶음. */
    const [saved] = await store.saveDetectedBundles([bundle([mention('102', { postId: '90000012' })])], '102');

    expect(saved?.id).toBe(2);
  });

  it('다른 계정으로 바꾸면 최소 기록도 보이지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.saveDetectedBundles([bundle([mention('101')], { status: 'completed', processedAt: 6_000 })], '101');
    await store.archiveBundles([{ ...POSTED_RECORD, status: 'completed', posted: null }]);

    await switchTo(store, NEW_ACCOUNT);

    await expect(store.listMinimalRecords()).resolves.toEqual([]);
    await expect(store.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(false);
  });

  it('형식 13에서 올리면 최소 기록 없이 이미 있던 묶음이 그대로 남는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 13으로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 13), '0.0.13');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ignored', '가짜 게시물', NULL, 0, 1000, 6000)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ status, processedAt }) => ({ status, processedAt }))).toEqual([{ status: 'completed', processedAt: 6_000 }]);
    await expect(store.listMinimalRecords()).resolves.toEqual([]);
  });
});

describe('다시 켜기', () => {
  it('카운트다운 중에 앱이 꺼져 준비됨으로 돌린 표시를 다시 열어도 그대로 읽는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [bundle([mention('101')], { status: 'ready', quitDuringCountdown: true }), bundle([mention('102', { postId: '90000012' })], { status: 'generating' })],
      '102',
    );

    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await reopened.listBundles()).map(({ status, quitDuringCountdown }) => ({ status, quitDuringCountdown }))).toEqual([
      { status: 'ready', quitDuringCountdown: true },
      { status: 'generating', quitDuringCountdown: false },
    ]);
  });

  it('남긴 초안 대기열을 다시 열어도 순서와 자리 그대로 읽고, 다시 남기면 앞서 남긴 것을 바꾼다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await expect(store.getGenerationQueue()).resolves.toEqual([]);

    await store.setGenerationQueue([
      { kind: 'flow', targetId: 3, priority: 'resume' },
      { kind: 'flow', targetId: 1, priority: 'user' },
      { kind: 'flow', targetId: 2, priority: 'auto' },
    ]);
    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await expect(reopened.getGenerationQueue()).resolves.toEqual([
      { kind: 'flow', targetId: 3, priority: 'resume' },
      { kind: 'flow', targetId: 1, priority: 'user' },
      { kind: 'flow', targetId: 2, priority: 'auto' },
    ]);

    await reopened.setGenerationQueue([{ kind: 'flow', targetId: 2, priority: 'auto' }]);
    await expect(reopened.getGenerationQueue()).resolves.toEqual([{ kind: 'flow', targetId: 2, priority: 'auto' }]);
    await reopened.setGenerationQueue([]);
    await expect(reopened.getGenerationQueue()).resolves.toEqual([]);
  });

  it('묶음을 지우면 묶음·멘션·내 답을 지우고 최소 기록도 남기지 않으며, 지운 글은 state.db와 WAL 어디에도 남지 않는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);
    /** 지울 글. 파일에서 찾기 쉽게 길게 둔다. */
    const secret = (label: string) => `${label} ${'q'.repeat(40)}`;
    await store.saveDetectedBundles(
      [
        bundle([mention('101', { text: secret('가짜 삭제 원문'), senderName: secret('가짜 삭제 송신자') })], {
          status: 'ready',
          editedText: secret('가짜 삭제 편집본'),
          answers: [{ answerId: '950000001', registeredDateTime: '20261020090000', excluded: false }],
        }),
        bundle([mention('102', { postId: '90000012' })], { status: 'ready' }),
      ],
      '102',
    );

    await store.deleteBundles([1]);

    expect((await store.listBundles()).map(({ id }) => id)).toEqual([2]);
    await expect(store.listMinimalRecords()).resolves.toEqual([]);
    await expect(store.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(false);
    for (const label of ['가짜 삭제 원문', '가짜 삭제 송신자', '가짜 삭제 편집본']) {
      expect(readFileSync(path).includes(Buffer.from(label))).toBe(false);
      expect(readFileSync(`${path}-wal`).includes(Buffer.from(label))).toBe(false);
    }
    db.close();
  });

  it('형식 21에서 올리면 남아 있던 시험 묶음은 멘션·내 답·대기열 자리째 지우고 일반 묶음과 최소 기록은 그대로 둔다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 21로 만든 DB. 시험 묶음 표시 열과 시험 멘션 표가 있다. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 21), '0.0.21');
    /** 묶음 줄을 넣는 문장. 마지막 값이 시험 묶음 표시다. */
    const insertBundle = old.prepare(
      `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, trial)
       VALUES (?, '-1', '900001', ?, '가짜 게시물', NULL, 1, 1000, NULL, ?)`,
    );
    insertBundle.run('90000011', 'ready', 0);
    insertBundle.run('90000012', 'generating', 1);
    insertBundle.run('90000013', 'ready', 1);
    /** 멘션 줄을 넣는 문장. 표 이름만 다르다. */
    const insertMention = (table: string, bundleId: number, postId: string) =>
      old
        .prepare(
          `INSERT INTO ${table} (post_id, remark_id, reply_id, bundle_id, project_id, alarm_id, sender_id, sender_name, registered_date_time, detected_at, text, answered, gone, gone_excluded)
           VALUES (?, '-1', '-1', ?, '900001', ?, 'sender@example.test', '보낸 사람', '20261019235000', 1000, '가짜 본문', 0, 0, 0)`,
        )
        .run(postId, bundleId, `${bundleId}01`);
    insertMention('mention', 1, '90000011');
    insertMention('trial_mention', 2, '90000012');
    insertMention('trial_mention', 3, '90000013');
    for (const bundleId of [1, 2, 3]) {
      old.prepare("INSERT INTO bundle_answer (bundle_id, answer_id, registered_date_time, excluded) VALUES (?, '950000001', '20261020090000', 0)").run(bundleId);
      old.prepare("INSERT INTO draft_queue (position, bundle_id, priority) VALUES (?, ?, 'user')").run(bundleId, bundleId);
    }
    old.prepare("INSERT INTO minimal_record (bundle_id, post_id, remark_id, status, processed_at) VALUES (9, '90000019', '-1', 'ignored', 2000)").run();
    old.close();

    /** 마지막 형식으로 올린 DB. */
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);

    expect((await store.listBundles()).map(({ id, postId, status, mentions }) => [id, postId, status, mentions.length])).toEqual([[1, '90000011', 'ready', 1]]);
    await expect(store.getGenerationQueue()).resolves.toEqual([{ kind: 'flow', targetId: 1, priority: 'user' }]);
    expect((await store.listMinimalRecords()).map(({ bundleId }) => bundleId)).toEqual([9]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM bundle_answer').get()).toEqual({ count: 1 });
    // 시험 전용 표와 열은 없어지고, 시험이던 위치는 다시 감지하지 않을 위치로 남지 않는다.
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'trial_mention'").all()).toEqual([]);
    expect((db.prepare('PRAGMA table_info(mention_bundle)').all() as { name: string }[]).map(({ name }) => name)).not.toContain('trial');
    await expect(store.hasMentionLocation({ postId: '90000012', remarkId: '-1', replyId: '-1' })).resolves.toBe(false);
    db.close();
  });

  it('형식 22에서 올리면 남긴 대기열의 줄은 순서와 자리 그대로 Flow 대상이 되고, 다른 종류의 대상도 함께 남길 수 있다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 22로 만든 DB. 대기열 줄은 묶음 ID만 담는다. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 22), '0.0.22');
    /** 대기열 한 줄을 넣는 문장. */
    const insertQueued = old.prepare('INSERT INTO draft_queue (position, bundle_id, priority) VALUES (?, ?, ?)');
    insertQueued.run(0, 3, 'resume');
    insertQueued.run(1, 1, 'user');
    insertQueued.run(2, 2, 'auto');
    old.close();

    /** 마지막 형식으로 올린 DB. */
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);

    await expect(store.getGenerationQueue()).resolves.toEqual([
      { kind: 'flow', targetId: 3, priority: 'resume' },
      { kind: 'flow', targetId: 1, priority: 'user' },
      { kind: 'flow', targetId: 2, priority: 'auto' },
    ]);
    await store.setGenerationQueue([
      { kind: 'sentry', targetId: 1, priority: 'resume' },
      { kind: 'flow', targetId: 1, priority: 'auto' },
    ]);
    db.close();
    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await expect(reopened.getGenerationQueue()).resolves.toEqual([
      { kind: 'sentry', targetId: 1, priority: 'resume' },
      { kind: 'flow', targetId: 1, priority: 'auto' },
    ]);
  });

  it('저장하지 않은 묶음이 하나라도 있으면 지우지 못하고 아무것도 바꾸지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles([bundle([mention('101')], { status: 'ready' })], '101');

    await expect(store.deleteBundles([1, 9])).rejects.toThrow();

    expect((await store.listBundles()).map(({ id }) => id)).toEqual([1]);
  });

  it('다른 계정으로 바꾸면 남긴 초안 대기열도 보이지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.setGenerationQueue([{ kind: 'flow', targetId: 1, priority: 'resume' }]);

    await switchTo(store, NEW_ACCOUNT);

    await expect(store.getGenerationQueue()).resolves.toEqual([]);
  });

  it('형식 14에서 올리면 이미 있던 묶음은 카운트다운 중 종료 표시가 없고, 남긴 대기열은 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 14로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 14), '0.0.14');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'posting', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    expect((await store.listBundles()).map(({ status, quitDuringCountdown }) => ({ status, quitDuringCountdown }))).toEqual([
      { status: 'posting', quitDuringCountdown: false },
    ]);
    await expect(store.getGenerationQueue()).resolves.toEqual([]);
  });
});

describe('수동 요청 묶음', () => {
  it('기준점을 옮기지 않고 저장하며, 다시 열어도 수동 요청 표시가 남고 그 멘션 위치는 다시 감지하지 않을 위치다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await store.setBaselineAlarmId('200');

    /** 저장한 수동 요청 묶음. 기준점 앞의 멘션이다. */
    const saved = await store.addManualBundle(bundle([mention('101')], { status: 'generating', manual: true }), []);

    expect(saved).toMatchObject({ id: 1, manual: true, mentions: [expect.objectContaining({ alarmId: '101' })] });
    /** 다시 연 저장소. */
    const reopened = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    expect((await reopened.listBundles()).map(({ id, manual, status }) => ({ id, manual, status }))).toEqual([{ id: 1, manual: true, status: 'generating' }]);
    await expect(reopened.getBaselineAlarmId()).resolves.toBe('200');
    await expect(reopened.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(true);
  });

  it('최소 기록만 남은 멘션이면 그 최소 기록을 지우고 새 묶음을 함께 저장한다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles([bundle([mention('101')], { status: 'completed', processedAt: 2_000 })], '101');
    await store.archiveBundles([
      { bundleId: 1, postId: '90000011', remarkId: '-1', mentions: [mention('101')], status: 'completed', processedAt: 2_000, posted: null },
    ]);

    /** 저장한 수동 요청 묶음. */
    const saved = await store.addManualBundle(bundle([mention('101')], { status: 'generating', manual: true }), [1]);

    expect(saved).toMatchObject({ id: 2, manual: true });
    await expect(store.listMinimalRecords()).resolves.toEqual([]);
    expect((await store.listBundles()).map(({ id, manual }) => ({ id, manual }))).toEqual([{ id: 2, manual: true }]);
    await expect(store.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(true);
  });

  it('멘션 위치가 다른 묶음에 이미 있으면 실패하고 최소 기록도 지우지 않는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.saveDetectedBundles(
      [bundle([mention('101')], { status: 'completed', processedAt: 2_000 }), bundle([mention('102', { postId: '90000012' })], { status: 'ready' })],
      '102',
    );
    await store.archiveBundles([
      { bundleId: 1, postId: '90000011', remarkId: '-1', mentions: [mention('101')], status: 'completed', processedAt: 2_000, posted: null },
    ]);

    await expect(
      store.addManualBundle(bundle([mention('101'), mention('102', { postId: '90000012' })], { status: 'generating', manual: true }), [1]),
    ).rejects.toThrow();

    expect((await store.listMinimalRecords()).map(({ bundleId }) => bundleId)).toEqual([1]);
    expect((await store.listBundles()).map(({ id }) => id)).toEqual([2]);
  });

  it('담당 업무 수동 요청 묶음은 주어진 최소 기록을 지우고 업무 처리 기록과 함께 저장하며, 다시 열어도 추정 배정 시각 표시가 남고 같은 업무를 다시 만들지 않는다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const store = new SqliteStateStore(db);
    await store.setAccount(OLD_ACCOUNT);
    await store.setBaselineAlarmId('200');
    /** 담당 업무 감지 상태. */
    const state = { accountId: OLD_ACCOUNT.userId, enabledAt: 1_000, baselineReady: true, baselineAlarmId: '300', initialPostIds: ['90000011'], pending: [] };
    await store.setAssignmentState(state);
    // 같은 본문 자리를 처리하고 최소 기록만 남은 본문 멘션 묶음과 담당 업무 묶음. 업무 묶음의 최소 기록만 지운다.
    await store.saveDetectedBundles([bundle([mention('101')], { status: 'completed', processedAt: 2_000 })], '200');
    /** 처리한 업무. */
    const assignment = { taskId: 'manual-task', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100' };
    await store.addAssignmentBundle(bundle([], { assignment, status: 'completed', processedAt: 2_000 }), OLD_ACCOUNT.userId);
    await store.archiveBundles([
      { bundleId: 1, postId: '90000011', remarkId: '-1', mentions: [mention('101')], status: 'completed', processedAt: 2_000, posted: null },
      { bundleId: 2, postId: '90000011', remarkId: '-1', mentions: [], status: 'completed', processedAt: 2_000, posted: null },
    ]);

    /** 근거 없이 알림 시각을 배정 시각으로 쓴 배정 자료. */
    const estimated = { ...assignment, assignedAt: '20261020090400', assignedAtEstimated: true };
    /** 저장한 수동 요청 묶음. */
    const saved = await store.addManualBundle(bundle([], { status: 'generating', manual: true, assignment: estimated }), [2]);
    db.close();

    expect(saved).toMatchObject({ id: 3, manual: true, assignment: estimated });
    /** 다시 연 저장소. */
    const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.0');
    const reopened = new SqliteStateStore(reopenedDb);
    try {
      expect(await reopened.listBundles()).toMatchObject([{ id: 3, manual: true, status: 'generating', mentions: [], assignment: estimated }]);
      expect((await reopened.listMinimalRecords()).map(({ bundleId }) => bundleId)).toEqual([1]);
      expect(await reopened.addAssignmentBundle(bundle([], { assignment }), OLD_ACCOUNT.userId)).toBeNull();
      await expect(reopened.getBaselineAlarmId()).resolves.toBe('200');
      await expect(reopened.getAssignmentState()).resolves.toEqual(state);

      // 처리한 적 없는 업무도 수동 요청 묶음과 함께 처리 기록이 생긴다.
      /** 다른 게시물의 처음 고른 업무. */
      const fresh = { ...assignment, taskId: 'fresh-task' };
      await reopened.addManualBundle(bundle([], { postId: '90000012', status: 'generating', manual: true, assignment: fresh }), []);
      expect(await reopened.addAssignmentBundle(bundle([], { postId: '90000012', assignment: fresh }), OLD_ACCOUNT.userId)).toBeNull();
    } finally {
      reopenedDb.close();
    }
  });

  it('형식 21에서 올리면 이미 있던 묶음은 수동 요청 묶음이 아니다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    /** 형식 21로 만든 DB. */
    const old = openDb(path, STATE_MIGRATIONS.slice(0, 21), '0.1.9');
    old
      .prepare(
        `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
         VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
      )
      .run();
    old.close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.10'));

    expect((await store.listBundles()).map(({ status, manual }) => ({ status, manual }))).toEqual([{ status: 'ready', manual: false }]);
  });
});

describe('앱 내 업데이트', () => {
  it('서명 검증에 실패한 버전을 여럿 남기면 다시 열어도 모두 읽고, 같은 버전은 한 번만 남으며, 뺀 버전은 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const first = openDb(path, STATE_MIGRATIONS, '0.1.0');
    /** 처음 연 저장소. */
    const firstStore = new SqliteStateStore(first);
    await firstStore.addSignatureFailedVersion('0.3.0');
    await firstStore.addSignatureFailedVersion('0.2.0');
    await firstStore.addSignatureFailedVersion('0.2.0');
    first.close();

    /** 다시 연 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));
    await expect(store.getSignatureFailedVersions()).resolves.toEqual(['0.2.0', '0.3.0']);

    await store.removeSignatureFailedVersion('0.2.0');
    await expect(store.getSignatureFailedVersions()).resolves.toEqual(['0.3.0']);
  });

  it('다른 계정으로 바꾸거나 계정을 지워도 서명 검증에 실패한 버전은 남는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.addSignatureFailedVersion('0.2.0');

    await switchTo(store, NEW_ACCOUNT);
    await store.deleteAccountsUnusedBefore(Number.MAX_SAFE_INTEGER);

    await expect(store.getSignatureFailedVersions()).resolves.toEqual(['0.2.0']);
  });

  it('형식 16에서 올리면 서명 검증에 실패한 버전이 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    openDb(path, STATE_MIGRATIONS.slice(0, 16), '0.0.16').close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

    await expect(store.getSignatureFailedVersions()).resolves.toEqual([]);
  });

  it('업데이트 시도를 남기면 다시 열어도 읽고, 바꾸면 마지막 것만 남으며, 지우면 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    const first = openDb(path, STATE_MIGRATIONS, '0.1.0');
    /** 처음 연 저장소. */
    const firstStore = new SqliteStateStore(first);
    await expect(firstStore.getUpdateAttempt()).resolves.toBeNull();
    await firstStore.setUpdateAttempt({ fromVersion: '0.1.0', toVersion: '0.2.0', attemptedAt: 1_000, rejected: false });
    await firstStore.setUpdateAttempt({ fromVersion: '0.1.0', toVersion: '0.2.0', attemptedAt: 1_000, rejected: true });
    first.close();

    /** 다시 연 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.2.0'));
    await expect(store.getUpdateAttempt()).resolves.toEqual({ fromVersion: '0.1.0', toVersion: '0.2.0', attemptedAt: 1_000, rejected: true });

    await store.clearUpdateAttempt();
    await expect(store.getUpdateAttempt()).resolves.toBeNull();
  });

  it('다른 계정으로 바꾸거나 계정을 지워도 업데이트 시도는 남는다', async () => {
    const store = new SqliteStateStore(openDb(join(dir, 'state.db'), STATE_MIGRATIONS, '0.1.0'));
    await store.setAccount(OLD_ACCOUNT);
    await store.setUpdateAttempt({ fromVersion: '0.1.0', toVersion: '0.2.0', attemptedAt: 1_000, rejected: false });

    await switchTo(store, NEW_ACCOUNT);
    await store.deleteAccountsUnusedBefore(Number.MAX_SAFE_INTEGER);

    await expect(store.getUpdateAttempt()).resolves.toMatchObject({ toVersion: '0.2.0' });
  });

  it('형식 17에서 올리면 업데이트 시도가 없다', async () => {
    /** `state.db` 경로. */
    const path = join(dir, 'state.db');
    openDb(path, STATE_MIGRATIONS.slice(0, 17), '0.1.0').close();

    /** 마지막 형식으로 올린 저장소. */
    const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.2.0'));

    await expect(store.getUpdateAttempt()).resolves.toBeNull();
  });
});

it('담당 업무 기준과 별도 감지 사유를 재시작 후 복원하고 계정 전환 때 계정마다 따로 보관한다', async () => {
  /** 실제 데이터베이스 파일. */
  const path = join(dir, 'assignment.db');
  /** 첫 연결과 저장소. */
  const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const store = new SqliteStateStore(db);
  await store.setAccount(OLD_ACCOUNT);
  await store.setBaselineAlarmId('77');
  await store.setAssignmentState({ accountId: OLD_ACCOUNT.userId, enabledAt: 1000, baselineReady: false, baselineAlarmId: null, initialPostIds: ['old-post'], pending: [] });
  /** 멘션을 만들지 않은 담당 업무 묶음. */
  const assigned = bundle([], { assignment: { taskId: 'different-task-id', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100' },
    status: 'already-answered', answers: [{ answerId: '805', registeredDateTime: '20261020090200', excluded: false }] });
  expect(await store.addAssignmentBundle(assigned, OLD_ACCOUNT.userId)).not.toBeNull();
  db.close();
  /** 다시 연 저장소. */
  const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const reopened = new SqliteStateStore(reopenedDb);
  try {
    expect(await reopened.getAssignmentState()).toMatchObject({ enabledAt: 1000, baselineReady: false });
    expect((await reopened.listBundles())[0]).toMatchObject({ assignment: assigned.assignment, mentions: [], status: 'already-answered', answers: assigned.answers });
    expect(await reopened.addAssignmentBundle(assigned, OLD_ACCOUNT.userId)).toBeNull();
    expect(await reopened.getBaselineAlarmId()).toBe('77');
    await switchTo(reopened, NEW_ACCOUNT);
    expect(await reopened.getAssignmentState()).toBeNull();
    expect(await reopened.listBundles()).toEqual([]);
    expect(await reopened.addAssignmentBundle(assigned, OLD_ACCOUNT.userId)).toBeNull();
    expect(await reopened.addAssignmentBundle(assigned, NEW_ACCOUNT.userId)).not.toBeNull();
    await switchTo(reopened, OLD_ACCOUNT);
    expect(await reopened.getAssignmentState()).toMatchObject({ enabledAt: 1000 });
    expect(await reopened.listBundles()).toMatchObject([{ assignment: assigned.assignment }]);
  } finally { reopenedDb.close(); }
});

it('같은 본문의 기존 멘션 묶음에 담당 업무 사유를 더해 저장하고 재시작 뒤에도 한 묶음으로 두 사유를 복원한다', async () => {
  /** 실제 데이터베이스 파일. */
  const path = join(dir, 'assignment-merge.db');
  /** 첫 연결과 저장소. */
  const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const store = new SqliteStateStore(db);
  await store.setAccount(OLD_ACCOUNT);
  /** 먼저 감지한 본문 멘션 묶음. */
  const [saved] = await store.saveDetectedBundles([bundle([mention('101')], { status: 'ready' })], '101');
  /** 같은 묶음에 더한 배정 자료. */
  const assignment = { taskId: 'merged-task', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100' };
  expect(await store.addAssignmentBundle({ ...saved!, assignment }, OLD_ACCOUNT.userId)).toMatchObject({ id: saved!.id, assignment });
  db.close();
  /** 다시 연 저장소. */
  const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const reopened = new SqliteStateStore(reopenedDb);
  try {
    expect(await reopened.listBundles()).toMatchObject([{ id: saved!.id, status: 'ready', assignment, mentions: [{ alarmId: '101', remarkId: '-1' }] }]);
    expect(await reopened.addAssignmentBundle(bundle([], { assignment }), OLD_ACCOUNT.userId)).toBeNull();
    expect(await reopened.listBundles()).toHaveLength(1);
  } finally { reopenedDb.close(); }
});

it('담당 해제 기록과 담당 해제 상태를 재시작 뒤에도 복원하고, 담당 해제 묶음을 최소 기록으로 보관한다', async () => {
  /** 실제 데이터베이스 파일. */
  const path = join(dir, 'assignment-removed.db');
  /** 첫 연결과 저장소. */
  const db = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const store = new SqliteStateStore(db);
  await store.setAccount(OLD_ACCOUNT);
  /** 해제 사유를 따로 둔 배정 자료. */
  const assignment = { taskId: 'removed-task', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100', unassignedAt: 5_000 };
  /** 초안 없이 멈춘 담당 업무 묶음. */
  const saved = await store.addAssignmentBundle(bundle([], { assignment, status: 'unassigned', processedAt: 5_000 }), OLD_ACCOUNT.userId);
  db.close();
  /** 다시 연 저장소. */
  const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.0');
  const reopened = new SqliteStateStore(reopenedDb);
  try {
    expect(await reopened.listBundles()).toMatchObject([{ id: saved!.id, status: 'unassigned', assignment }]);
    /** 보관할 최소 기록. */
    const record = { bundleId: saved!.id, postId: '90000011', remarkId: '-1', mentions: [], status: 'unassigned' as const, processedAt: 5_000, posted: null };
    await reopened.archiveBundles([record]);
    await expect(reopened.listMinimalRecords()).resolves.toEqual([record]);
  } finally { reopenedDb.close(); }
});

it('형식 19에서 올리면 이미 있던 최소 기록과 그 멘션 위치·답한 범위가 그대로 남는다', async () => {
  /** `state.db` 경로. */
  const path = join(dir, 'state.db');
  /** 형식 19로 만든 DB. */
  const old = openDb(path, STATE_MIGRATIONS.slice(0, 19), '0.0.19');
  /** 올린 뒤 읽을 최소 기록. 게시됨은 완료함이 된다. */
  const record = {
    bundleId: 1, postId: '90000011', remarkId: '-1', mentions: [{ postId: '90000011', remarkId: '-1', replyId: '-1' }],
    status: 'completed' as const, processedAt: 6_000,
    posted: { postedId: '950000001', answeredMentions: [{ postId: '90000011', remarkId: '-1', replyId: '-1' }, { postId: '90000011', remarkId: '701', replyId: '-1' }] },
  };
  // 지금 저장 코드는 뒤 형식의 열까지 쓰므로, 형식 19의 최소 기록은 직접 넣는다.
  old.exec(`
    INSERT INTO minimal_record (bundle_id, post_id, remark_id, status, processed_at, posted_id) VALUES (1, '90000011', '-1', 'posted', 6000, '950000001');
    INSERT INTO minimal_record_mention (post_id, remark_id, reply_id, bundle_id) VALUES ('90000011', '-1', '-1', 1);
    INSERT INTO minimal_record_answered (bundle_id, post_id, remark_id, reply_id) VALUES (1, '90000011', '-1', '-1'), (1, '90000011', '701', '-1');
  `);
  old.close();

  /** 마지막 형식으로 올린 저장소. */
  const store = new SqliteStateStore(openDb(path, STATE_MIGRATIONS, '0.1.0'));

  await expect(store.listMinimalRecords()).resolves.toEqual([record]);
  await expect(store.hasMentionLocation({ postId: '90000011', remarkId: '-1', replyId: '-1' })).resolves.toBe(true);
});

it('형식 18에서 올리면 이미 있던 묶음은 담당 업무 사유 없이 남고 감지 기준 없이 시작하며, 그 본문에 더한 배정은 재시작 뒤에도 한 번만 기록된다', async () => {
  /** `state.db` 경로. */
  const path = join(dir, 'state.db');
  /** 담당 업무 저장 구조가 생기기 전 형식 18로 만든 DB. */
  const old = openDb(path, STATE_MIGRATIONS.slice(0, 18), '0.1.4');
  // 지금 저장 코드는 계정 표의 뒤 형식을 쓰므로, 형식 18의 계정 줄은 직접 넣는다.
  old.prepare("INSERT INTO account (id, user_id, name, division, email) VALUES (1, 'old@example.test', '옛 사용자', '옛 팀', 'old@example.test')").run();
  // 담당 업무 기능 전에 감지한 본문 묶음. 지금 저장소는 새 열까지 쓰므로 그 형식의 열만 직접 넣는다.
  old
    .prepare(
      `INSERT INTO mention_bundle (post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
       VALUES ('90000011', '-1', '900001', 'ready', '가짜 게시물', NULL, 0, 1000, NULL)`,
    )
    .run();
  old.close();

  /** 마지막 형식으로 올린 저장소. */
  const upgradedDb = openDb(path, STATE_MIGRATIONS, '0.1.5');
  const upgraded = new SqliteStateStore(upgradedDb);
  /** 같은 본문에 나중에 더한 배정 자료. */
  const assignment = { taskId: 'upgraded-task', authorId: 'author@example.test', authorName: '작성자', assignedAt: '20261020090100' };
  try {
    expect(await upgraded.getAssignmentState()).toBeNull();
    /** 올린 뒤 읽은 묶음. */
    const [loaded] = await upgraded.listBundles();
    expect(loaded).toMatchObject({ status: 'ready', postTitle: '가짜 게시물' });
    expect(loaded?.assignment).toBeUndefined();
    expect(await upgraded.addAssignmentBundle({ ...loaded!, assignment }, OLD_ACCOUNT.userId)).toMatchObject({ id: loaded!.id, assignment });
  } finally { upgradedDb.close(); }

  /** 다시 연 저장소. */
  const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.5');
  const reopened = new SqliteStateStore(reopenedDb);
  try {
    expect(await reopened.listBundles()).toMatchObject([{ status: 'ready', assignment }]);
    expect(await reopened.addAssignmentBundle(bundle([], { assignment }), OLD_ACCOUNT.userId)).toBeNull();
    expect(await reopened.listBundles()).toHaveLength(1);
  } finally { reopenedDb.close(); }
});

it('형식 30에서 올리면 게시됨과 무시함이 보관 중인 계정까지 완료함이 되고, 처리한 시각과 게시한 글이 답한 범위는 그대로다', async () => {
  /** `state.db` 경로. */
  const path = join(dir, 'state.db');
  /** 형식 30으로 만든 DB. 움직이는 계정과 보관 중인 계정이 하나씩 있다. */
  const old = openDb(path, STATE_MIGRATIONS.slice(0, 30), '0.1.16');
  old.exec(`
    INSERT INTO account (user_id, name, division, email, active, last_used_at) VALUES
      ('old@example.test', '옛 사용자', '옛 팀', 'old@example.test', 0, 1000),
      ('new@example.test', '새 사용자', '새 팀', 'new@example.test', 1, 2000);
  `);
  /** 묶음 한 줄을 넣는 문장. */
  const insertBundle = old.prepare(
    `INSERT INTO mention_bundle (id, account_id, post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at, posting)
     VALUES (?, ?, ?, '-1', '900001', ?, '가짜 게시물', NULL, 0, 1000, ?, ?)`,
  );
  /** 올라간 글이 있는 게시 기록. */
  const posting = JSON.stringify({ body: '답', sentAt: 5_000, postedId: '950000001', failure: null, answeredMentions: [{ postId: '90000011', remarkId: '-1', replyId: '-1' }] });
  insertBundle.run(1, 'new@example.test', '90000011', 'posted', 6_000, posting);
  insertBundle.run(2, 'new@example.test', '90000012', 'ignored', 6_100, null);
  insertBundle.run(3, 'new@example.test', '90000013', 'ready', null, null);
  insertBundle.run(4, 'new@example.test', '90000014', 'already-answered', 6_200, null);
  insertBundle.run(5, 'old@example.test', '90000011', 'posted', 6_300, posting);
  insertBundle.run(6, 'old@example.test', '90000012', 'ignored', 6_400, null);
  old.exec(`
    INSERT INTO minimal_record (bundle_id, account_id, post_id, remark_id, status, processed_at, posted_id) VALUES
      (11, 'new@example.test', '90000021', '-1', 'posted', 2100, '950000011'),
      (12, 'new@example.test', '90000022', '-1', 'ignored', 2200, NULL),
      (13, 'new@example.test', '90000023', '-1', 'unassigned', 2300, NULL),
      (14, 'old@example.test', '90000021', '-1', 'ignored', 2400, NULL);
    INSERT INTO minimal_record_mention (account_id, post_id, remark_id, reply_id, bundle_id) VALUES
      ('new@example.test', '90000021', '-1', '-1', 11),
      ('new@example.test', '90000022', '-1', '-1', 12),
      ('old@example.test', '90000021', '-1', '-1', 14);
    INSERT INTO minimal_record_answered (bundle_id, post_id, remark_id, reply_id) VALUES (11, '90000021', '-1', '-1'), (11, '90000021', '701', '-1');
  `);
  old.close();

  /** 마지막 형식으로 올린 DB. */
  const db = openDb(path, STATE_MIGRATIONS, '0.1.17');
  /** 올린 DB의 저장소. */
  const store = new SqliteStateStore(db);
  /** 상태와 처리한 시각만 본 묶음. */
  const statuses = (bundles: readonly MentionBundle[]) => bundles.map(({ id, status, processedAt }) => [id, status, processedAt]);

  expect(statuses(await store.listBundles())).toEqual([
    [1, 'completed', 6_000],
    [2, 'completed', 6_100],
    [3, 'ready', null],
    [4, 'already-answered', 6_200],
  ]);
  expect((await store.listBundles())[0]?.posting?.postedId).toBe('950000001');
  expect(statuses(await store.listStoredBundles())).toEqual([
    [5, 'completed', 6_300],
    [6, 'completed', 6_400],
  ]);
  await expect(store.listMinimalRecords()).resolves.toEqual([
    {
      bundleId: 11, postId: '90000021', remarkId: '-1', mentions: [{ postId: '90000021', remarkId: '-1', replyId: '-1' }], status: 'completed', processedAt: 2_100,
      posted: { postedId: '950000011', answeredMentions: [{ postId: '90000021', remarkId: '-1', replyId: '-1' }, { postId: '90000021', remarkId: '701', replyId: '-1' }] },
    },
    { bundleId: 12, postId: '90000022', remarkId: '-1', mentions: [{ postId: '90000022', remarkId: '-1', replyId: '-1' }], status: 'completed', processedAt: 2_200, posted: null },
    { bundleId: 13, postId: '90000023', remarkId: '-1', mentions: [], status: 'unassigned', processedAt: 2_300, posted: null },
  ]);
  await expect(store.hasMentionLocation({ postId: '90000022', remarkId: '-1', replyId: '-1' })).resolves.toBe(true);

  // 완료함은 올린 뒤의 최소 기록 표에도 들어간다.
  await store.archiveBundles([{ bundleId: 6, postId: '90000012', remarkId: '-1', mentions: [], status: 'completed', processedAt: 6_400, posted: null }]);
  await switchTo(store, OLD_ACCOUNT);
  expect((await store.listMinimalRecords()).map(({ bundleId, status, processedAt }) => [bundleId, status, processedAt])).toEqual([
    [6, 'completed', 6_400],
    [14, 'completed', 2_400],
  ]);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  db.close();
});

it('형식 31에서 올리면 옛 묶음은 내보낸 적 없는 묶음으로 열리고, 내보낸 기록은 앱을 다시 켜도 남으며 최소 기록으로 옮기지 않는다', async () => {
  /** `state.db` 경로. */
  const path = join(dir, 'state.db');
  /** 내보낸 기록 칸이 없는 형식 31로 만든 DB. */
  const old = openDb(path, STATE_MIGRATIONS.slice(0, 31), '0.1.16');
  old.exec(`
    INSERT INTO account (user_id, name, division, email, active, last_used_at) VALUES ('old@example.test', '옛 사용자', '옛 팀', 'old@example.test', 1, 1000);
    INSERT INTO mention_bundle (account_id, post_id, remark_id, project_id, status, post_title, connect_url, new_mention_count, created_at, processed_at)
      VALUES ('old@example.test', '90000011', '-1', '900001', 'completed', '가짜 게시물', NULL, 0, 1000, 2000);
  `);
  old.close();

  /** 마지막 형식으로 올린 저장소. */
  const upgradedDb = openDb(path, STATE_MIGRATIONS, '0.1.17');
  const upgraded = new SqliteStateStore(upgradedDb);
  /** 올린 뒤 읽은 묶음. */
  const [loaded] = await upgraded.listBundles();
  expect(loaded).toMatchObject({ status: 'completed', processedAt: 2000, lastExport: null });
  /** 내보낸 기록. */
  const lastExport = { path: '/내보냄/a.md', at: 3000, fingerprint: 'abc' };
  await upgraded.saveBundle({ ...loaded!, lastExport });
  upgradedDb.close();

  /** 다시 연 저장소. */
  const reopenedDb = openDb(path, STATE_MIGRATIONS, '0.1.17');
  try {
    expect((await new SqliteStateStore(reopenedDb).listBundles())[0]?.lastExport).toEqual(lastExport);
    /** 최소 기록 표의 칸 이름. */
    const columns = (reopenedDb.pragma('table_info(minimal_record)') as { name: string }[]).map(({ name }) => name);
    expect(columns).not.toContain('last_export');
  } finally {
    reopenedDb.close();
  }
});
