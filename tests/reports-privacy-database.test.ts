import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
} from "vitest";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { runtimeDb, asUser, forbidden } from "./helpers/runtime-db";
let db: PGlite;
const t = randomUUID(),
  other = randomUUID(),
  s = randomUUID(),
  peer = randomUUID(),
  c = randomUUID(),
  c2 = randomUUID(),
  a = randomUUID(),
  a2 = randomUUID(),
  m = randomUUID(),
  first = randomUUID(),
  final = randomUUID(),
  foreign = randomUUID(),
  log = randomUUID();
async function rpc(name: string, args: unknown[] = []): Promise<any> {
  return (
    await db.query<{ v: any }>(
      `select public.${name}(${args.map((_, i) => "$" + (i + 1)).join(",")}) v`,
      args,
    )
  ).rows[0].v;
}
const create = (
  o: {
    works?: string[];
    version?: number;
    publish?: boolean;
    key?: string;
    title?: string;
    confirmed?: boolean;
  } = {},
) =>
  rpc("create_growth_report", [
    c,
    s,
    "2026-01-01",
    "2026-12-31",
    o.works ?? [final],
    o.title ?? "성장 기록",
    "원문을 읽고 남긴 관찰",
    o.publish ?? true,
    o.confirmed ?? true,
    o.version ?? 0,
    o.key ?? randomUUID(),
  ]);
describe("Reviewed reports and privacy operations", () => {
  beforeAll(async () => {
    db = await runtimeDb();
    for (const id of [t, other, s, peer])
      await db.query("insert into auth.users(id) values($1)", [id]);
    await db.query(
      "update public.profiles set role='teacher' where id=any($1::uuid[])",
      [[t, other]],
    );
    await db.exec("update public.profiles set consent_status='verified'");
    await db.query(
      "insert into public.classrooms(id,teacher_id,name) values($1,$2,'보고서 반'),($3,$4,'다른 반')",
      [c, t, c2, other],
    );
    await db.query(
      "insert into public.enrollments(classroom_id,student_id) values($1,$2),($3,$4)",
      [c, s, c2, peer],
    );
    await db.query(
      "insert into public.missions(id,slug,title,theme,grade_band,prompt,description,minutes) values($1,'report-test','생각','empathy','3-4','질문','설명',10)",
      [m],
    );
    await db.query(
      "insert into public.assignments(id,classroom_id,mission_id,mission_snapshot) select x.id,x.cls,m.id,to_jsonb(m) from public.missions m cross join(values($1::uuid,$2::uuid),($3::uuid,$4::uuid))x(id,cls) where m.id=$5",
      [a, c, a2, c2, m],
    );
    for (const [
      id,
      assignment,
      student,
      version,
      status,
      title,
      body,
      date,
    ] of [
      [
        first,
        a,
        s,
        1,
        "revision_requested",
        "처음 생각",
        "처음 쓴 문장",
        "2026-03-01",
      ],
      [
        final,
        a,
        s,
        2,
        "completed",
        "다시 생각",
        "근거를 더한 문장",
        "2026-03-02",
      ],
      [
        foreign,
        a2,
        peer,
        1,
        "completed",
        "다른 반",
        "보여 주면 안 되는 글",
        "2026-03-02",
      ],
    ])
      await db.query(
        "insert into public.submissions(id,assignment_id,student_id,version,status,title,body,created_at,request_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [
          id,
          assignment,
          student,
          version,
          status,
          title,
          body,
          date,
          randomUUID(),
        ],
      );
    for (let i = 0; i < 3; i++)
      await db.query(
        "insert into public.reading_logs(id,classroom_id,student_id,book,read_on,status,thought) values($1,$2,$3,$4,$5,'completed','책을 읽고 생각했어요')",
        [
          i === 0 ? log : randomUUID(),
          c,
          s,
          { title: "같은 책", author: "같은 저자", isbn: "1234567890" },
          i === 2 ? "2025-03-01" : "2026-03-01",
        ],
      );
    await db.query(
      "insert into public.activity_events(student_id,classroom_id,kind,source_key,xp,coins,created_at) values($1,$2,'attendance','one',5,0,'2026-03-02T01:00:00Z'),($1,$2,'attendance','two',5,0,'2026-03-02T02:00:00Z')",
      [s, c],
    );
  });
  afterAll(() => db.close());
  beforeEach(() => db.exec("begin"));
  afterEach(() => db.exec("rollback;reset role"));
  it("checks classroom roster eligibility and never returns another classroom's student", async () => {
    await asUser(db, t);
    expect(await rpc("report_student_readiness", [c, [s, peer]])).toEqual({ [s]: "ready" });
    await db.exec("reset role");
    await db.query("update public.profiles set consent_status='pending' where id=$1", [s]);
    await asUser(db, t);
    expect(await rpc("report_student_readiness", [c, [s]])).toEqual({ [s]: "consent" });
    expect(await forbidden(db, () => rpc("report_selected_works", [c, s, null, null, [final]]))).toContain("BF_FORBIDDEN");
    await asUser(db, other);
    expect(await forbidden(db, () => rpc("report_student_readiness", [c, [s]]))).toContain("BF_FORBIDDEN");
  });
  it("searches all pages of a delegated class by display name without exposing identifiers or widening report access", async () => {
    const reviewer = randomUUID();
    await db.query("insert into auth.users(id) values($1)", [reviewer]);
    await db.query("update public.profiles set role='teacher',consent_status='verified' where id=$1", [reviewer]);
    await db.query(
      "insert into private.classroom_staff(classroom_id,user_id,permissions,expires_at) values($1,$2,array['review'],now()+interval '1 day')",
      [c, reviewer],
    );
    const names = Array.from({ length: 32 }, (_, i) => "CI 학습자 " + String(i + 1).padStart(2, "0"));
    await db.query(
      "insert into auth.users(id,raw_user_meta_data) select gen_random_uuid(),jsonb_build_object('display_name',name) from unnest($1::text[]) as name",
      [names],
    );
    await db.query(
      "insert into public.enrollments(classroom_id,student_id) select $1,id from public.profiles where display_name=any($2::text[])",
      [c, names],
    );
    await db.query("update public.profiles set display_name='CI 학습자 다른 학급' where id=$1", [peer]);
    await asUser(db, reviewer);
    const nameSearch = (query: string, page = 1, classroom = c) =>
      rpc("report_staff_name_search", [classroom, query, page]);
    const first = await nameSearch("  ci 학습자  ");
    const second = await nameSearch("ci 학습자", 2);
    expect([first.total, second.total]).toEqual([32, 32]);
    expect(first.students.map((learner: { display_name: string }) => learner.display_name)).toEqual(names.slice(0, 30));
    expect(second.students.map((learner: { display_name: string }) => learner.display_name)).toEqual(names.slice(30));
    expect(Object.keys(second.students[0]).sort()).toEqual(["display_name", "id"]);
    const pending = second.students[0].id;
    expect(await rpc("report_student_readiness", [c, [pending, peer]])).toEqual({ [pending]: "consent" });
    expect(await forbidden(db, () => rpc("growth_report_state", [c, pending]))).toContain("BF_FORBIDDEN");
    expect(await nameSearch("%")).toEqual({ students: [], total: 0 });
    expect(await forbidden(db, () => nameSearch("학습자", 1, c2))).toContain("BF_FORBIDDEN");
    await asUser(db, s);
    expect(await forbidden(db, () => nameSearch("학습자"))).toContain("BF_FORBIDDEN");
    await db.exec("reset role");
    await db.query("update private.classroom_staff set expires_at=now() where classroom_id=$1 and user_id=$2", [c, reviewer]);
    await asUser(db, reviewer);
    expect(await forbidden(db, () => nameSearch("학습자"))).toContain("BF_FORBIDDEN");
  });
  it("resolves off-page works by exact id and period without exposing writing text", async () => {
    await db.exec("reset role");
    await db.query(`
      with extra as (
        insert into public.assignments(classroom_id, mission_id, mission_snapshot)
        select $1, m.id, to_jsonb(m) from public.missions m cross join generate_series(1,20) where m.id=$2
        returning id
      )
      insert into public.submissions(assignment_id, student_id, version, status, title, body, created_at, request_id)
      select extra.id, $3, 1, 'completed', '최근 합성 글', '최근 합성 원문', '2026-03-03', gen_random_uuid() from extra
    `, [c, m, s]);
    await asUser(db, t);
    const page1 = await rpc("growth_report_state", [c, s, null, null, 1]);
    const page2 = await rpc("growth_report_state", [c, s, null, null, 2]);
    expect(page1.works.some((work: { id: string }) => work.id === final)).toBe(false);
    expect(page2.works.map((work: { id: string }) => work.id)).toEqual([final]);
    const selected = (from: string, ids: string[]) =>
      db.query("select * from public.report_selected_works($1,$2,$3,$4,$5)", [c, s, from, "2026-03-03", ids]);
    expect((await selected("2026-03-01", [first, final, foreign])).rows)
      .toEqual([{ id: final, title: "다시 생각", version: 2 }]);
    expect((await selected("2026-03-03", [final])).rows).toEqual([]);
  });
  it("scopes counts to class and period without duplicate books or activity days", async () => {
    await asUser(db, t);
    const v = await rpc("growth_report_state", [
      c,
      s,
      "2026-01-01",
      "2026-12-31",
      1,
    ]);
    expect(v.counts).toMatchObject({
      readingLogs: 2,
      completedBooks: 1,
      completedMissions: 1,
      resubmissions: 1,
      xp: 10,
      attendanceDays: 1,
    });
    expect(v.works.map((x: any) => x.id)).toEqual([final]);
    expect(
      await forbidden(db, () => rpc("growth_report_state", [c2, peer])),
    ).toContain("BF_FORBIDDEN");
  });
  it("saves frozen classroom evidence for delegated reviewers within their active class and student scope", async () => {
    const reviewer = randomUUID(), reader = randomUUID();
    const ownActivity = randomUUID(), otherActivity = randomUUID();
    await db.query(
      "insert into auth.users(id) values($1),($2)",
      [reviewer, reader],
    );
    await db.query(
      "update public.profiles set role='teacher',consent_status='verified' where id=any($1::uuid[])",
      [[reviewer, reader]],
    );
    await db.query(
      "insert into private.classroom_staff(classroom_id,user_id,permissions,expires_at) values($1,$2,array['review'],now()+interval '1 day'),($1,$3,array['read'],now()+interval '1 day')",
      [c, reviewer, reader],
    );
    await db.query(
      "insert into private.class_activities(id,classroom_id,snapshot) values($1,$2,jsonb_build_object('title','교사가 살핀 종이 활동')),($3,$4,jsonb_build_object('title','다른 반 활동'))",
      [ownActivity, c, otherActivity, c2],
    );
    await db.query(
      "insert into private.paper_activity_checks(activity_id,student_id,teacher_id,note,created_at) values($1,$2,$3,'원문에서 근거를 찾았어요','2026-03-02T02:00:00Z'),($4,$5,$6,'다른 반 관찰','2026-03-02T02:00:00Z')",
      [ownActivity, s, t, otherActivity, peer, other],
    );
    const from = "2026-03-01", until = "2026-03-31";
    const source = "paper:" + ownActivity;
    await asUser(db, t);
    const ownerState = await rpc("growth_report_state", [c, s, from, until, 1]);
    const owner = await rpc("create_classroom_report", [
      c, s, from, until, [], "담임 관찰 기록", "근거를 확인했어요",
      ownerState.latestVersion, randomUUID(), ownerState.sourceToken, [source],
    ]);
    expect(owner.version).toBe(1);

    await asUser(db, reviewer);
    const reviewState = await rpc("growth_report_state", [c, s, from, until, 1]);
    const report = (sources = [source], key = randomUUID(), learner = s) =>
      rpc("create_classroom_report", [
        c, learner, from, until, [], "공동교사 관찰 기록", "근거를 확인했어요",
        reviewState.latestVersion, key, reviewState.sourceToken, sources,
      ]);
    expect(await forbidden(db, () => report(["paper:" + otherActivity]))).toContain("BF_FORBIDDEN");
    expect(await forbidden(db, () => report([source], randomUUID(), peer))).toContain("BF_FORBIDDEN");
    const key = randomUUID();
    const saved = await report([source], key);
    expect(saved.version).toBe(2);
    expect(await report([source], key)).toEqual(saved);
    const persisted = await db.query(
      "select created_by, published_at, snapshot->'sources' as sources from public.term_reports where id=$1",
      [saved.id],
    );
    expect(persisted.rows).toEqual([{
      created_by: reviewer,
      published_at: null,
      sources: [expect.objectContaining({
        key: source,
        title: "교사가 살핀 종이 활동",
        body: "원문에서 근거를 찾았어요",
      })],
    }]);

    for (const actor of [reader, other, s]) {
      await asUser(db, actor);
      expect(await forbidden(db, () => report([source], key))).toContain("BF_FORBIDDEN");
    }
    await db.exec("reset role");
    await db.query("update public.profiles set consent_status='pending' where id=$1", [s]);
    await asUser(db, reviewer);
    expect(await forbidden(db, () => report([source], key))).toContain("BF_FORBIDDEN");
    await db.exec("reset role");
    await db.query("update public.profiles set consent_status='verified' where id=$1", [s]);
    await asUser(db, t);
    expect(await rpc("collaboration_command", [
      "revoke_staff", { classroom: c, target: reviewer, revision: 1 }, randomUUID(),
    ])).toEqual({ revoked: true });
    await asUser(db, reviewer);
    expect(await forbidden(db, () => report([source], key))).toContain("BF_FORBIDDEN");
    expect(await forbidden(db, () => report())).toContain("BF_FORBIDDEN");
  });
  it("requires teacher review and preserves immutable, versioned first and final work snapshots", async () => {
    await asUser(db, t);
    expect(await forbidden(db, () => create({ confirmed: false }))).toContain(
      "BF_INVALID_INPUT",
    );
    const key = randomUUID(),
      r = await create({ key });
    expect(await create({ key })).toEqual(r);
    expect(await forbidden(db, () => create({ key, title: "변조" }))).toContain(
      "BF_IDEMPOTENCY_CONFLICT",
    );
    expect(await forbidden(db, () => create())).toContain("BF_REPORT_CONFLICT");
    const snapshot = (
      await db.query<{ snapshot: any }>(
        "select snapshot from public.term_reports where id=$1",
        [r.id],
      )
    ).rows[0].snapshot;
    expect(snapshot.works[0]).toMatchObject({
      firstBody: "처음 쓴 문장",
      body: "근거를 더한 문장",
    });
    expect(
      await forbidden(db, () => create({ works: [foreign], version: 1 })),
    ).toContain("BF_FORBIDDEN");
    await db.exec("reset role");
    expect(
      await forbidden(db, () =>
        db.query("update public.term_reports set snapshot='{}' where id=$1", [
          r.id,
        ]),
      ),
    ).toContain("BF_REPORT_IMMUTABLE");
    await asUser(db, t);
    expect((await create({ version: 1, publish: false })).version).toBe(2);
    expect(
      (
        await db.query(
          "select id from public.term_reports where published_at is not null",
        )
      ).rows,
    ).toHaveLength(0);
    await rpc("report_review_command", [r.id, "review", 1, randomUUID()]);
    await rpc("report_review_command", [r.id, "publish", 2, randomUUID()]);
    await asUser(db, s);
    expect(
      (await db.query("select id from public.term_reports")).rows,
    ).toHaveLength(1);
    await asUser(db, peer);
    expect(
      (await db.query("select id from public.term_reports")).rows,
    ).toHaveLength(0);
  });
  it("blocks published report access after withdrawal", async () => {
    await asUser(db, t);
    const r = await create();
    await rpc("report_review_command", [r.id, "review", 1, randomUUID()]);
    await rpc("report_review_command", [r.id, "publish", 2, randomUUID()]);
    await db.exec("reset role");
    await db.query(
      "update public.profiles set consent_status='pending' where id=$1",
      [s],
    );
    await asUser(db, s);
    expect(
      (await db.query("select id from public.term_reports")).rows,
    ).toHaveLength(0);
    expect(
      await forbidden(db, () =>
        rpc("register_export_receipt", [
          "growth",
          [r.id],
          "docx",
          "기록",
          null,
          randomUUID(),
        ]),
      ),
    ).toContain("BF_FORBIDDEN");
  });
  it("blocks stale reviewed sources, invalid transitions, and grants immediate withdrawal", async () => {
    await asUser(db, t);
    const state = await rpc("growth_report_state", [c, s, null, null, 1]);
    const args = [
      c,
      s,
      null,
      null,
      [],
      "새 초안",
      "",
      0,
      randomUUID(),
      state.sourceToken,
    ];
    const r = await rpc("create_reviewed_report", args);
    expect(
      await forbidden(db, () =>
        rpc("report_review_command", [r.id, "publish", 1, randomUUID()]),
      ),
    ).toContain("BF_REPORT_TRANSITION");
    const key = randomUUID(),
      reviewed = await rpc("report_review_command", [r.id, "review", 1, key]);
    expect(
      await rpc("report_review_command", [r.id, "review", 1, key]),
    ).toEqual(reviewed);
    await asUser(db, other);
    expect(
      await forbidden(db, () =>
        rpc("report_review_command", [r.id, "publish", 2, randomUUID()]),
      ),
    ).toContain("BF_FORBIDDEN");
    await asUser(db, t);
    await rpc("report_review_command", [r.id, "publish", 2, randomUUID()]);
    await asUser(db, s);
    expect(
      (await db.query("select id from public.term_reports")).rows,
    ).toHaveLength(1);
    await asUser(db, t);
    await rpc("report_review_command", [r.id, "withdraw", 3, randomUUID()]);
    await asUser(db, s);
    expect(
      (await db.query("select id from public.term_reports")).rows,
    ).toHaveLength(0);
    await db.exec("reset role");
    await db.query(
      "update public.reading_logs set thought='검토 뒤 변경' where id=$1",
      [log],
    );
    await asUser(db, t);
    expect(
      await forbidden(db, () =>
        rpc("report_review_command", [r.id, "review", 4, randomUUID()]),
      ),
    ).toContain("BF_REPORT_SOURCE_CHANGED");
    expect(await rpc("create_reviewed_report", args)).toEqual(r);
    args[8] = randomUUID();
    expect(
      await forbidden(db, () => rpc("create_reviewed_report", args)),
    ).toContain("BF_REPORT_SOURCE_CHANGED");
  });
  it("creates private drafts in a bounded batch and reports each conflict without duplicating retries", async () => {
    await asUser(db, t);
    expect(await forbidden(db,()=>rpc("batch_report_drafts",[c,null,null,null,randomUUID()]))).toContain("BF_INVALID_INPUT");
    const state = await rpc("growth_report_state", [c, s, null, null, 1]);
    const key = randomUUID(),
      items = [
        {
          student: s,
          title: "함께 만든 초안",
          note: "",
          version: 0,
          token: state.sourceToken,
        },
        {
          student: peer,
          title: "다른 학급",
          note: "",
          version: 0,
          token: "0".repeat(64),
        },
      ];
    const args = [c, null, null, items, key];
    const r = await rpc("batch_report_drafts", args);
    expect(r.map((x: any) => x.ok)).toEqual(
      expect.arrayContaining([true, false]),
    );
    expect(await rpc("batch_report_drafts", args)).toEqual(r);
    expect(
      (
        await db.query(
          "select id from public.term_reports where published_at is not null",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("limits receipts to visible sources and protects private inventory revisions", async () => {
    await asUser(db, t);
    const key = randomUUID(),
      args = ["reading", [log], "docx", "독서 사본", null, key],
      id = await rpc("register_export_receipt", args);
    expect(await rpc("register_export_receipt", args)).toBe(id);
    expect(
      await forbidden(db, () =>
        rpc("register_export_receipt", [
          "reading",
          [log],
          "docx",
          "다른 제목",
          null,
          key,
        ]),
      ),
    ).toContain("BF_IDEMPOTENCY_CONFLICT");
    await rpc("update_export_receipt", [
      id,
      0,
      "retained",
      "2027-03-01",
      "보관 위치 확인",
    ]);
    expect(
      await forbidden(db, () =>
        rpc("update_export_receipt", [id, 0, "removed", null, ""]),
      ),
    ).toContain("BF_RECEIPT_CONFLICT");
    await asUser(db, other);
    expect(
      (await db.query("select id from public.export_receipts")).rows,
    ).toHaveLength(0);
    expect(
      await forbidden(db, () => rpc("register_export_receipt", args)),
    ).toContain("BF_FORBIDDEN");
  });
  it("requires policy evidence, confirmation, idempotency and class ownership", async () => {
    await asUser(db, t);
    const key = randomUUID(),
      args = [c, 365, "학교 보관 정책 확인", true, key];
    expect(
      await forbidden(db, () =>
        rpc("review_privacy_policy", [c, 365, "근거", false, key]),
      ),
    ).toContain("BF_CONFIRM_REQUIRED");
    await rpc("review_privacy_policy", args);
    await rpc("review_privacy_policy", args);
    expect((await rpc("privacy_policy_state"))[0]).toMatchObject({
      current_review: true,
      retention_days: 365,
      note: "학교 보관 정책 확인",
    });
    expect(
      await forbidden(db, () =>
        rpc("review_privacy_policy", [
          c,
          400,
          "학교 보관 정책 확인",
          true,
          key,
        ]),
      ),
    ).toContain("BF_IDEMPOTENCY_CONFLICT");
    await asUser(db, other);
    expect(
      await forbidden(db, () =>
        rpc("review_privacy_policy", [c, 365, "다른 반", true, randomUUID()]),
      ),
    ).toContain("row-level security");
  });
});
