import android.view.InputEvent;
import android.view.MotionEvent;

import java.lang.reflect.Method;

/**
 * 双指上滑手势注入小工具（仅用于按 V2238A 锁屏界面提示「双指上滑即可解锁设备」模拟用户的解锁手势）。
 * 通过 app_process 以 shell 身份运行，反射调用 InputManager.injectInputEvent 注入两点 MotionEvent。
 * 不修改任何系统设置/锁屏配置；如出现密码面板不会被本工具处理。
 */
public class MultiSwipe {
    static final int MODE_WAIT_FOR_FINISH = 2;

    public static void main(String[] args) throws Exception {
        int x1 = Integer.parseInt(args[0]);
        int y1 = Integer.parseInt(args[1]);
        int y2 = Integer.parseInt(args[2]);
        int steps = args.length > 3 ? Integer.parseInt(args[3]) : 24;
        long durMs = args.length > 4 ? Long.parseLong(args[4]) : 350L;
        int gap = args.length > 5 ? Integer.parseInt(args[5]) : 180;
        int dx2 = args.length > 6 ? Integer.parseInt(args[6]) : 0;

        Class<?> sm = Class.forName("android.os.ServiceManager");
        android.os.IBinder binder = (android.os.IBinder) sm.getMethod("getService", String.class).invoke(null, "input");
        if (binder == null) throw new IllegalStateException("input service binder is null");
        Class<?> stub = Class.forName("android.hardware.input.IInputManager$Stub");
        Object im = stub.getMethod("asInterface", android.os.IBinder.class).invoke(null, binder);
        Method inject = im.getClass().getMethod("injectInputEvent", InputEvent.class, int.class);

        MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[2];
        for (int i = 0; i < 2; i++) {
            props[i] = new MotionEvent.PointerProperties();
            props[i].id = i;
            props[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
        }
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[2];
        for (int i = 0; i < 2; i++) coords[i] = new MotionEvent.PointerCoords();

        long down = android.os.SystemClock.uptimeMillis();
        int xa = x1 - gap / 2;
        int xb = x1 + dx2 + gap / 2;

        // pointer 0 down
        set(coords[0], xa, y1);
        set(coords[1], xb, y1);
        boolean r0 = send(inject, im, down, down, MotionEvent.ACTION_DOWN, 1, props, coords);
        sleep(16);
        // pointer 1 down
        long t = down + 20;
        boolean r1 = send(inject, im, down, t, MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, props, coords);
        boolean rm = true;
        for (int s = 1; s <= steps; s++) {
            float f = (float) s / steps;
            float yy = y1 + (y2 - y1) * f;
            set(coords[0], xa, yy);
            set(coords[1], xb, yy);
            long tt = down + 20 + Math.round(durMs * f);
            rm &= send(inject, im, down, tt, MotionEvent.ACTION_MOVE, 2, props, coords);
            sleep(Math.max(4, (int) (durMs / steps)));
        }
        long endT = down + 20 + durMs + 30;
        set(coords[0], xa, y2);
        set(coords[1], xb, y2);
        boolean r2 = send(inject, im, down, endT, MotionEvent.ACTION_POINTER_UP | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, props, coords);
        sleep(16);
        boolean r3 = send(inject, im, down, endT + 20, MotionEvent.ACTION_UP, 1, props, coords);
        System.out.println("MultiSwipe injected x=" + xa + "," + xb + " y=" + y1 + "->" + y2 + " steps=" + steps + " dur=" + durMs
                + " results=" + r0 + "," + r1 + "," + rm + "," + r2 + "," + r3);
    }

    static void set(MotionEvent.PointerCoords c, float x, float y) {
        c.x = x;
        c.y = y;
        c.pressure = 1.0f;
        c.size = 1.0f;
    }

    static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }

    @SuppressWarnings("deprecation")
    static boolean send(Method inject, Object im, long down, long t, int action, int count,
                     MotionEvent.PointerProperties[] props, MotionEvent.PointerCoords[] coords) throws Exception {
        MotionEvent ev = MotionEvent.obtain(down, t, action, count, props, coords,
                0, 0, 1.0f, 1.0f, 0, 0, 0x00001002 /* SOURCE_TOUCHSCREEN */, 0);
        Object r = inject.invoke(im, ev, MODE_WAIT_FOR_FINISH);
        ev.recycle();
        return Boolean.TRUE.equals(r);
    }
}
