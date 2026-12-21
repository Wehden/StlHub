"use client";

import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Bounds, OrbitControls } from "@react-three/drei";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { Color, SRGBColorSpace, type BufferGeometry } from "three";
import { SectionInspector } from "./SectionInspector";
import type { ColorPreview } from "@/lib/preview";

type Part = { geometry: BufferGeometry; color: Color; opacity: number };

type ViewerProps = { url: string; colorUrl?: string; showMeasurements?: boolean; previewSide?: "Before" | "After" };

function savedMeasurements(geometry: BufferGeometry) {
  const vertices = geometry.getAttribute("position")?.count;
  if (!vertices || vertices % 3 !== 0) throw new Error("Incomplete STL triangles");
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) throw new Error("Missing STL bounds");
  const dimensions = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  if (!dimensions.every(Number.isFinite)) throw new Error("Invalid STL bounds");
  const size = dimensions.map(value => Number(value.toPrecision(6))).join(" × ");
  const triangles = vertices / 3;
  return `X × Y × Z · ${size} mm (assumed) · ${triangles.toLocaleString()} ${triangles === 1 ? "triangle" : "triangles"}`;
}

function LoadedViewer({ url, colorUrl, showMeasurements, previewSide }: ViewerProps) {
  const [measurements, setMeasurements] = useState("Measuring…");
  const [saved, setSaved] = useState<BufferGeometry | null>(null);
  const [parts, setParts] = useState<Part[]>([]);
  const [status, setStatus] = useState("Loading model…");
  useEffect(() => {
    const controller = new AbortController();
    const geometries: BufferGeometry[] = [];
    const loader = new STLLoader();
    function parse(data: ArrayBuffer) {
      const geometry = loader.parse(data);
      geometries.push(geometry);
      return geometry;
    }
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('STL unavailable');
        const data = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        const geometry = parse(data);
        // Color parts can differ from the printable STL. Measure only the download.
        if (showMeasurements || previewSide) {
          setMeasurements(savedMeasurements(geometry));
          setSaved(geometry);
        }
        setParts([{ geometry, color: new Color('#4271ae'), opacity: 1 }]);
        setStatus(colorUrl ? 'Loading colors…' : '');
      } catch {
        if (!controller.signal.aborted) {
          setSaved(null);
          setMeasurements("Size unavailable");
          setStatus("Unable to load this model.");
        }
        return;
      }
      if (!colorUrl) return;
      try {
        const response = await fetch(colorUrl, { signal: controller.signal });
        if (!response.ok) throw new Error('Color preview unavailable');
        const preview: ColorPreview = await response.json();
        if (controller.signal.aborted) return;
        setParts(preview.parts.map(part => ({
          geometry: parse(Uint8Array.from(atob(part.stl), c => c.charCodeAt(0)).buffer),
          color: new Color().setRGB(part.color[0], part.color[1], part.color[2], SRGBColorSpace),
          opacity: part.color[3],
        })));
        setStatus('');
      } catch {
        if (!controller.signal.aborted) setStatus('Color preview unavailable · showing printable mesh');
      }
    }
    void load();
    return () => {
      controller.abort();
      for (const geometry of geometries) geometry.dispose();
    };
  }, [url, colorUrl, showMeasurements, previewSide]);

  return (
    <div className="flex h-full w-full flex-col">
      <div className="relative min-h-0 flex-1">
        <Canvas frameloop="demand" shadows camera={{ position: [120, 100, 120], up: [0, 0, 1], fov: 40 }}>
          <color attach="background" args={["#111318"]} />
          <ambientLight intensity={0.7} />
          <directionalLight position={[80, 120, 60]} intensity={1.1} castShadow />
          <directionalLight position={[-80, -40, -60]} intensity={0.3} />
          {parts.length > 0 && (
            <Bounds key={parts.map(p => p.geometry.uuid).join(',')} fit clip observe margin={1.8}>
              {parts.map(part => (
                <mesh key={part.geometry.uuid} geometry={part.geometry} castShadow receiveShadow>
                  <meshStandardMaterial color={part.color} opacity={part.opacity} transparent={part.opacity < 1} roughness={0.65} metalness={0} />
                </mesh>
              ))}
            </Bounds>
          )}
          <OrbitControls makeDefault enableDamping dampingFactor={0.1} />
        </Canvas>
        {status && <p role="status" className="pointer-events-none absolute bottom-3 left-3 right-3 text-center text-xs text-neutral-400">{status}</p>}
      </div>
      {(showMeasurements || previewSide) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-neutral-300">
          <p role="status" className="break-words">{previewSide ? null : "Saved STL · "}{measurements}</p>
          {saved && <SectionInspector key={saved.uuid} geometry={saved} previewSide={previewSide} />}
        </div>
      )}
    </div>
  );
}

export function ModelViewer({ url, colorUrl, showMeasurements, previewSide }: Omit<ViewerProps, "url"> & { url: string | null }) {
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-neutral-500">
        No model yet — ask the chat to design something.
      </div>
    );
  }
  return <LoadedViewer key={url} url={url} colorUrl={colorUrl} showMeasurements={showMeasurements} previewSide={previewSide} />;
}
