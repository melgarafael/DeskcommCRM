import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";

import { portaDosHoteis } from "../_porta";
import { DetalheDoHotel } from "../_components/DetalheDoHotel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hotel" };

export default async function HotelPage({ params }: { params: Promise<{ id: string }> }) {
  await portaDosHoteis();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  return <DetalheDoHotel id={id} />;
}
