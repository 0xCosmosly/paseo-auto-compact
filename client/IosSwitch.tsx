import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, View } from "react-native";

export interface SwitchGeometry {
  trackWidth: number;
  trackHeight: number;
  thumbSize: number;
  inset: number;
}

export const DESKTOP_SWITCH: SwitchGeometry = {
  trackWidth: 34,
  trackHeight: 20,
  thumbSize: 16,
  inset: 2,
};

export const TOUCH_SWITCH: SwitchGeometry = {
  trackWidth: 44,
  trackHeight: 26,
  thumbSize: 22,
  inset: 2,
};

export function IosSwitch({
  value,
  disabled,
  geometry,
  theme,
}: {
  value: boolean;
  disabled: boolean;
  geometry: SwitchGeometry;
  theme: PluginTheme;
}) {
  const progress = useRef(new Animated.Value(value ? 1 : 0)).current;
  const mounted = useRef(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(enabled);
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (enabled) => setReduceMotion(enabled),
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      progress.setValue(value ? 1 : 0);
      return;
    }
    if (reduceMotion) {
      progress.setValue(value ? 1 : 0);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: value ? 1 : 0,
      duration: 180,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, reduceMotion, value]);

  const travel = geometry.trackWidth - geometry.thumbSize - geometry.inset * 2;
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, travel],
  });

  return (
    <View
      style={{
        width: geometry.trackWidth,
        height: geometry.trackHeight,
        borderRadius: geometry.trackHeight / 2,
        padding: geometry.inset,
        justifyContent: "center",
        backgroundColor: value ? theme.colors.accent : "rgba(120, 120, 128, 0.32)",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Animated.View
        style={{
          width: geometry.thumbSize,
          height: geometry.thumbSize,
          borderRadius: geometry.thumbSize / 2,
          backgroundColor: value ? theme.colors.accentForeground : "#FFFFFF",
          transform: [{ translateX }],
          shadowColor: "#000000",
          shadowOffset: { width: 0, height: 1 },
          shadowOpacity: 0.25,
          shadowRadius: 2,
          elevation: 2,
        }}
      />
    </View>
  );
}
