interface StatusBannerProps {
  title: string;
  description: string;
}

export const StatusBanner = ({ title, description }: StatusBannerProps) => (
  <section className="hero-banner">
    <div>
      <p className="eyebrow">PID Serial Tuning Assistant</p>
      <h1>{title}</h1>
    </div>
    <p>{description}</p>
  </section>
);
