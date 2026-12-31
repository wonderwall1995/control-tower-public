import { useState } from 'react'
import ktLogo from '../../assets/logos/kt.png'
import { FeatureHome } from '../../help/FeatureHome'
import { uiId } from '../ui/uiId'

interface DropZoneProps {
  onDrop: (files: FileList) => void
  onOpenDialog: () => void
  /** Header clicks: closes an open Help page. */
  homeClicks: number
}

export function DropZone({ onDrop, onOpenDialog, homeClicks }: DropZoneProps) {
  const [dragging, setDragging] = useState(false)

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(true)
  }

  const handleDragLeave = () => setDragging(false)

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer.files.length > 0) {
      onDrop(e.dataTransfer.files)
    }
  }

  return (
    <div
      className={`dropzone ${dragging ? 'dragging' : ''}`}
      {...uiId('MN.dropzone')}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* control-tower home (REQ-0022): the KT picture opens Help, or a CSV when Help is off; dropping a CSV still works. */}
      <FeatureHome feature="kt" reset={homeClicks} onDefault={onOpenDialog}>{open =>
        <img className="dropzone-logo" src={ktLogo} alt="KT 홈 그림: 안개 바다 위의 방랑자" title="눌러서 Help 보기" onClick={open} {...uiId('MN.home-logo')} />}</FeatureHome>
    </div>
  )
}
