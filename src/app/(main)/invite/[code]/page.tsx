"use client";

import { useParams } from "next/navigation";
import InviteLanding from "@/components/InviteLanding";

export default function InvitePage() {
  const params = useParams();
  const code = params?.code as string;
  return <InviteLanding code={code} />;
}
