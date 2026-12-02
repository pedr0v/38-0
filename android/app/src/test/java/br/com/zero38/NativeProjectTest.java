package br.com.zero38;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class NativeProjectTest {

    @Test
    public void testPackageUsesStorePackageName() {
        assertEquals("br.com.zero38", NativeProjectTest.class.getPackage().getName());
    }
}
