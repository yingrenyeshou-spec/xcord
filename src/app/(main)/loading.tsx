export default function MainRouteLoading() {
  return (
    <div
      role="status"
      aria-label="ページを読み込み中"
      className="flex-1 min-h-0 w-full overflow-hidden p-4 md:p-6"
    >
      <span className="sr-only">ページを読み込んでいます</span>
      <div className="mx-auto w-full max-w-6xl animate-pulse space-y-5">
        <div className="h-8 w-48 rounded-lg bg-tertiary" />
        <div className="h-12 w-full max-w-xl rounded-xl bg-tertiary" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_280px]">
          <div className="space-y-4">
            <div className="h-36 rounded-2xl bg-tertiary" />
            <div className="h-52 rounded-2xl bg-tertiary" />
            <div className="h-44 rounded-2xl bg-tertiary" />
          </div>
          <div className="hidden space-y-4 md:block">
            <div className="h-40 rounded-2xl bg-tertiary" />
            <div className="h-64 rounded-2xl bg-tertiary" />
          </div>
        </div>
      </div>
    </div>
  );
}
