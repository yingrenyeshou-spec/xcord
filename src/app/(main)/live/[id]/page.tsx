"use client";

import dynamic from "next/dynamic";

const LiveRoomClient = dynamic(() => import("@/components/live/LiveRoomClient"), { ssr: false });

export default function LiveRoomPage({ params }: { params: { id: string } }) {
  return <LiveRoomClient streamId={params.id} />;
}
