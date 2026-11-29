import { formatKoreanDate } from "@/lib/rules";

const dateOnly = { year: "numeric", month: "long", day: "numeric" } as const;

export function ReadingRecordDates({ readOn, createdAt }: { readOn: string; createdAt?: string }) {
  return <>
    <span>읽은 날 <time dateTime={readOn}>{formatKoreanDate(readOn, dateOnly)}</time></span>
    {createdAt && <> · <span>기록한 날 <time dateTime={createdAt}>{formatKoreanDate(createdAt, dateOnly)}</time></span></>}
  </>;
}
