import LapSidebar from '@/components/LapSidebar'
import TraceGroup from '@/components/TraceGroup'
import AiPanel from '@/components/AiPanel'

export default function Viewer() {
  return (
    <div className="flex h-full gap-0">
      <LapSidebar />

      {/* Center column */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <TraceGroup />
      </div>

      <AiPanel />
    </div>
  )
}
