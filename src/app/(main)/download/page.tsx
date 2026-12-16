import YouTubeDownloader from "@/components/YouTubeDownloader";

export default function DownloadPage() {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6">
      <h1 className="mb-4 text-xl font-bold">ダウンロード</h1>
      <div className="flex flex-col gap-4">
        <YouTubeDownloader />
      </div>
    </div>
  );
}
