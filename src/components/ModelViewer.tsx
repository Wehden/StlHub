"use client";

import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Bounds, OrbitControls } from "@react-three/drei";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { Color, SRGBColorSpace, type BufferGeometry } from "three";
import type { ColorPreview } from "@/lib/preview";

type Part = { geometry: BufferGeometry; color: Color; opacity: number };

function LoadedViewer({ url, colorUrl }: { url: string; colorUrl?: string }) {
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
        setParts([{ geometry: parse(data), color: new Color('#4271ae'), opacity: 1 }]);
        setStatus(colorUrl ? 'Loading colors…' : '');
      } catch {
        if (!controller.signal.aborted) setStatus('Unable to load this model.');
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
  }, [url, colorUrl]);

  return (
    <div className="relative h-full w-full">
      <Canvas shadows camera={{ position: [120, 100, 120], up: [0, 0, 1], fov: 40 }}>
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
  );
}

export function ModelViewer({ url, colorUrl }: { url: string | null; colorUrl?: string }) {
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-neutral-500">
        No model yet — ask the chat to design something.
      </div>
    );
  }
  return <LoadedViewer key={url} url={url} colorUrl={colorUrl} />;
}
