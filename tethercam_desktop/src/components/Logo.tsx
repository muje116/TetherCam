import React from 'react';

interface LogoProps {
  size?: number;
  className?: string;
}

const Logo: React.FC<LogoProps> = ({ size = 28, className }) => (
  <img
    className={`tethr-logo ${className ?? ''}`}
    width={size}
    height={size}
    src="/branding/tethercam-logo-bg.png"
    alt="TetherCam"
  />
);

export default Logo;
