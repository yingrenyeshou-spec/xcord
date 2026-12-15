"use client";

import dynamic from "next/dynamic";
import { use } from "react";

const LiveRoomClient = dynamic(() => import("@/components/live/LiveRoomClient"), { ssr: false });

export default function LiveRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <LiveRoomClient streamId={id} />;
}
