import Image from "next/image";

export default function ShipGoodsLogo() {
  return (
    <span className="inline-flex items-center whitespace-nowrap font-extrabold leading-none tracking-[-0.045em] text-[#102244]">
      <Image
        src="/brand/shipgoods.png"
        alt=""
        width={48}
        height={48}
        priority
        unoptimized
        className="h-[1.65em] w-[1.65em] -ml-[0.19em] mr-[0.12em]"
      />
      <span>Ship<span className="text-[#154fea]">Goods</span></span>
    </span>
  );
}
