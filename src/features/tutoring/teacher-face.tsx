import React from 'react';
import Image from 'next/image';

const FACE = '/avatars/xiaotuanzi-teacher.svg';

/** Keep the bundled SVG unoptimized inside the unclipped avatar frame. */
export function TeacherFace({size, alt = ''}: {size: number; alt?: string}) {
  return (
    <span className="teacher-avatar-frame" style={{width: size, height: size}}>
      <Image unoptimized src={FACE} alt={alt} width={size} height={size} draggable={false} />
    </span>
  );
}
