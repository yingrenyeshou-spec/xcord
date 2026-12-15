"use client";

import dynamic from "next/dynamic";
import { use } from "react";

const LiveRoomClient = dynamic(() => import("@/components/live/LiveRoomClient"), { ssr: false });

export default function LiveRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto">
      <LiveRoomClient streamId={id} />
    </div>
  );
}
